// Render existing native grant requests per consumer and the matching proposal apply selector.
export function transitConsumers(registry, scope) {
  const consumers = scope.affectedProjects.map(row => registry.projects.find(p => p.id === row.projectId));
  if (consumers.some(project => !project)) {
    const code = 'TRANSIT_CONSUMER_MISSING';
    throw Object.assign(new Error(code), { transitReason: code });
  }
  if (new Set(consumers.map(p => p.adminPolicy)).size > 1) {
    const code = 'TRANSIT_MIXED_ADMIN_POLICIES';
    const detail = JSON.stringify(consumers.map(p => ({ projectId: p.id, project: p.project, policy: p.adminPolicy })));
    throw Object.assign(new Error(`${code}: ${detail}`), { transitReason: code, transitPolicyDetail: detail });
  }
  return consumers;
}
export function transitHandoff(registry, scope, workspace, registration, shellCommand) {
  const consumers = transitConsumers(registry, scope);
  const grantRequired = consumers.some(p => p.adminPolicy === 'grant-required');
  const base = ['aiwg', 'effect', 'keys', 'register'];
  const registrationPreviewCommand = shellCommand([...base, ...registration, '--dry-run']);
  const registrationCommand = grantRequired
    ? shellCommand([...base, '--workspace', workspace]) + (consumers.length === 1 ? ' --grant "$GRANT"' : ' --authorize "$PLAN"')
    : shellCommand([...base, ...registration, '--interactive']);
  const registrationGrantCommands = grantRequired ? consumers.map(project => ({ projectId: project.id, workspace: project.workspace.path,
    tool: 'aiwg_authorization_grant_request', arguments: { tier: 'administrative', actionDigest: '$PLAN',
      delegationRef: '$DELEGATION', expiresAt: '$EXPIRES_AT', categories: ['admin.effect-keys.write'],
      targets: [`repo:${project.project}`], environments: ['local'], resources: ['host:effect-key-registry'],
      verbs: ['write'], maxImpact: 'medium', maxUses: 1 } })) : [];
  return { registrationPreviewCommand, registrationCommand, registrationGrantCommands };
}
export function printTransitHandoff(value) {
  const requests = value.registrationGrantCommands ?? [];
  let text = `Preview: ${value.registrationPreviewCommand}\n`;
  if (requests.length) {
    text += 'Run the preview once. Set PLAN to its saved plan digest. Request native confirmation in each listed workspace; replace $PLAN, $DELEGATION and $EXPIRES_AT with reviewed values. Policy thresholds may require additional approvals.\n';
    for (const request of requests) text += `Grant command for ${request.projectId} (MCP server workspace ${request.workspace}):\n${request.tool} ${JSON.stringify(request.arguments)}\n`;
    text += requests.length === 1 ? 'Set GRANT to the confirmed grant ID, then apply:\n' : 'After grants exist in every consuming project, apply the same saved plan:\n';
  } else text += 'Retry at your terminal and confirm the plan digest:\n';
  return text + value.registrationCommand + '\n';
}
