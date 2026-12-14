// Synthetic hook-runtime outcomes for offline loader, timeout and wire-boundary checks.
export async function sessionToolHook() {
  switch (process.env.AIWG_TEST_HOOK_BEHAVIOR) {
    case 'throw': throw new Error('PRIVATE SYNTHETIC INPUT');
    case 'hang': return new Promise(() => { setInterval(() => {}, 1000); });
    case 'allow': return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'allow' } };
    case 'silent': return undefined;
    default: return { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' } };
  }
}
