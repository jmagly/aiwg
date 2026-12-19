// Reuses the native grant confirmation path for exact signed role assignments.
import { z } from 'zod';
import { buildChoiceSchema, clientSupportsFormElicitation, elicitWithRequestId } from '../elicitation.mjs';
import { randomUUID } from 'node:crypto';
export function registerRoleAuthorizationTool(server, { projectRoot, authorizationApi, reply, authorizationTimeoutMs }) {
  const schema = z.strictObject({ roleYaml: z.string().min(1).max(65536), agent: z.string().min(1).max(256),
    repo: z.string().min(1).max(256), environment: z.enum(['local', 'development', 'test', 'testnet']),
    principal: z.string().min(1).max(256), delegationRef: z.string().min(1).max(256), expiresAt: z.string().min(1) });
  const connectionId = `role-session:${randomUUID()}`;
  server.registerTool('aiwg_role_grant_request', { title: 'Request a signed access role assignment',
    description: 'Ask the person through native form elicitation to approve exact role YAML and its agent assignment as a standard-tier grant. A role wider than its delegation is refused; no grant, including an administrative one, can widen it. Narrow the role, or extend the delegation in a new trust root version.',
    inputSchema: schema, annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false } }, async (args, extra) => {
    let api;
    try {
      if (!clientSupportsFormElicitation(server)) return reply({ status: 'not-recorded', reason: 'form-elicitation-required' }, true);
      api = await authorizationApi('authorization-role-capture');
      const sessionId = extra?.sessionId ?? connectionId;
      const { grant, question } = await api.prepareRoleAuthorizationGrant(projectRoot, schema.parse(args),
        { sessionId, id: extra?.authInfo?.clientId ?? `session:${sessionId}` });
      const { requestedSchema } = buildChoiceSchema({ key: 'confirm', title: 'Approve this exact role and assignment?',
        options: [{ value: 'confirm', label: 'Confirm role and assignment' }, { value: 'decline', label: 'Decline' }] });
      const { result, requestId } = await elicitWithRequestId(server, { mode: 'form', message: question, requestedSchema,
        _meta: { 'aiwg.io/authorization-event': randomUUID() } }, { signal: extra?.signal, relatedRequestId: extra?.requestId, timeout: authorizationTimeoutMs });
      if (!extra?.signal?.aborted && (result?.action === 'decline'
        || result?.action === 'accept' && result?.content?.confirm === 'decline')) {
        return reply({ status: 'declined', reason: 'user-declined' });
      }
      if (extra?.signal?.aborted || result?.action !== 'accept' || result?.content?.confirm !== 'confirm') {
        return reply({ status: 'not-recorded', reason: 'native-confirmation-required' });
      }
      return reply(await api.recordConfirmedAuthorizationGrant(projectRoot, grant, requestId, result, { signal: extra?.signal }));
    } catch (error) {
      return reply(api?.authorizationExpiryRefusal(error) ?? { status: 'not-recorded', reason: error?.reason?.startsWith('authorization-tier-unavailable')
        ? 'authorization-tier-unavailable' : 'invalid-role-or-confirmation-unavailable' }, true);
    }
  });
}
