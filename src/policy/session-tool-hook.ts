// Claude ordinary sessions escalate gated calls without granting platform permission.
import { isAbsolute, resolve } from 'node:path';
import { loadHitlLayers } from './hitl-config.js';
import { checkHitlAuthorization } from './hitl-check.js';
import { classifySessionTool } from './session-tool-action.js';
import type { PreToolEvent } from '../roles/tool-input.js';

export function sessionToolAsk(reason = 'AIWG authorization could not be checked. Review this tool call.') {
  return { hookSpecificOutput: { hookEventName: 'PreToolUse' as const, permissionDecision: 'ask' as const,
    permissionDecisionReason: reason } };
}

/** No cached approvals and no allow response: each invocation rechecks its exact input. */
export async function sessionToolHook(payload: unknown): Promise<ReturnType<typeof sessionToolAsk> | undefined> {
  try {
    const event = payload as PreToolEvent;
    if (!event || typeof event.hook_event_name !== 'string') return sessionToolAsk();
    if (event.hook_event_name !== 'PreToolUse') return undefined;
    if (typeof event.cwd !== 'string' || !isAbsolute(event.cwd)) return sessionToolAsk();
    const cwd = resolve(event.cwd);
    const loaded = await loadHitlLayers(cwd);
    if (!loaded.layers.some(layer => layer.policy?.sessionHook === true)) return undefined;
    if (typeof event.tool_name !== 'string' || !event.tool_name || !event.tool_input
      || typeof event.tool_input !== 'object' || Array.isArray(event.tool_input)) return sessionToolAsk();
    const classified = await classifySessionTool(cwd, event);
    if (!classified) return undefined;
    const gate = await checkHitlAuthorization(cwd, classified.action);
    if (!classified.mustAsk && gate.decision === 'auto-authorized') return undefined;
    return sessionToolAsk('AIWG requires human review for this tool call.');
  } catch { return sessionToolAsk(); }
}
