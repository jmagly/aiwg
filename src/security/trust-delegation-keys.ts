// Parse explicit identity/provider sets without silently discarding duplicate identities.
import type { AuthoringFlags } from './trust-authoring-edits.js';

export const delegationKeyFlags = ['--delegation-key', '--admin-delegation-key'];
export function delegationKeyError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}
export function delegationKeys(flags: AuthoringFlags, admin: boolean): Array<{ principal: string; provider: string }> | undefined {
  const flag = admin ? '--admin-delegation-key' : '--delegation-key';
  if (!flags.has(flag)) return undefined;
  const inputs = flags.get(flag)!;
  if (!inputs.length || inputs.some(value => !value.trim())) throw delegationKeyError('DELEGATION_KEYS_EMPTY');
  const seen = new Set<string>();
  return inputs.map(value => {
    const parts = value.split('=');
    const validId = (id: string) => /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/.test(id);
    if (parts.length !== 2 || !validId(parts[0]) || parts[0] === 'root' || !validId(parts[1])) throw delegationKeyError('DELEGATION_KEY_IDENTITY_INVALID');
    const [principal, provider] = parts;
    if (seen.has(principal)) throw delegationKeyError('DELEGATION_KEY_DUPLICATE');
    seen.add(principal);
    return { principal, provider };
  });
}
