// Deterministic shape fixtures; cryptographic role binding is exercised against a real ledger in unit tests.
export function buildRoleFixtures() {
  const value = { apiVersion: 'role-bundle.aiwg.io/v1', roleYaml: 'kind: OpsRole\n', roleDigest: `sha256:${'a'.repeat(64)}`,
    workspace: '/synthetic/workspace', assignment: { agent: 'researcher', repo: 'example/repo', environment: 'local' },
    grantId: 'synthetic-role-grant', effectId: `eff1_${'a'.repeat(52)}`, recordHash: `sha256:${'b'.repeat(64)}`,
    signer: { keyId: `sha256:${'c'.repeat(64)}`, principal: 'synthetic-operator', delegationRef: 'standard' }, delegationRef: 'standard' };
  const missing = structuredClone(value) as Partial<typeof value>; delete missing.roleDigest;
  return new Map<string, unknown>([['valid/role-bundle.assignment.json', value],
    ['invalid/role-bundle.missing-digest.json', missing], ['invalid/role-bundle.unknown-field.json', { ...value, approvedByAgent: true }],
    ['invalid/role-bundle.invalid-environment.json', { ...value, assignment: { ...value.assignment, environment: 'production' } }]]);
}
