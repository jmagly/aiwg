// Closed flag grammar for registry commands; a subsystem opens its own independently checked group.
import { isAbsolute, resolve } from 'node:path';
import type { HostSubsystem } from './schema-types.js';
export const SUBSYSTEMS: HostSubsystem[] = ['review', 'job', 'delivery', 'custom'];
// Intentionally hidden: reserved parser inputs have no implemented lifecycle operation.
export const hiddenRegistryFlags = ['show-locators', 'probe', 'stage-public', 'out'] as const;
const groupValues = new Set(['id', 'kind', 'path', 'service', 'account', 'expected-keyid', 'public-key-file']);
const groupBooleans = new Set(['dormant', 'confirm-loaded-key']);
const values = new Set(['approver-key-id', 'apply-plan', 'approval', 'workspace', 'tenant', 'project', 'expected-config-digest', 'expected-registry-digest', 'trust', 'trust-root', 'trust-state',
  'expected-root-sha256', 'expected-root-version', 'expected-root-file-digest', 'expected-state-file-digest', 'archive-reason', 'prepare-admin-plan',
  'key-path', 'format', 'project-id', 'expected-record-digest', 'reason', 'transaction-id', 'grant', 'authorize', 'routine-ref', 'principal', 'tier', 'approval-ref',
  'next-root', 'expected-next-root-sha256', 'record-file', 'record-kind', 'out', 'root', 'fingerprint', 'next', 'expected-installed-root-sha256', 'authorization-project-id',
  'previous-root', 'pin-source', 'ack-dropped-revocations']);
const booleans = new Set(['plan', 'interactive', 'dry-run', 'repair-state', 'retry', 'restore-previous', 'enable-strict', 'all-writers-upgraded',
  'provision', 'stage-public', 'show-locators', 'probe', 'json', 'first-enrollment', 'ack-first-enrollment-no-admin', 'accept-forward', 'repin-tool', 'ack-same-computer']);
export interface RegistryArgs {
  flags: Map<string, string | true>;
  groups: Array<{ subsystem: HostSubsystem; flags: Map<string, string | true> }>;
  delegations: string[];
}
export function parseRegistryArgs(args: readonly string[]): RegistryArgs {
  const result: RegistryArgs = { flags: new Map(), groups: [], delegations: [] };
  let current: Map<string, string | true> | undefined;
  for (let index = 0; index < args.length; index++) {
    const flag = args[index];
    if (!/^--[a-z][a-z0-9-]*$/.test(flag)) throw new Error('Unexpected registry operand or malformed flag');
    const name = flag.slice(2);
    if (name === 'subsystem') {
      const subsystem = args[++index] as HostSubsystem;
      if (!SUBSYSTEMS.includes(subsystem) || result.groups.some(group => group.subsystem === subsystem)) throw new Error('Supply each subsystem at most once');
      current = new Map(); result.groups.push({ subsystem, flags: current }); continue;
    }
    const grouped = groupValues.has(name) || groupBooleans.has(name);
    const target = grouped ? current : result.flags;
    if (!target || (!grouped && !values.has(name) && !booleans.has(name) && name !== 'delegation')) throw new Error(`Unknown or ungrouped flag: ${flag}`);
    const boolean = booleans.has(name) || groupBooleans.has(name);
    const value = boolean ? true : args[++index];
    if (value === undefined || typeof value === 'string' && value.startsWith('--')) throw new Error(`Missing value for ${flag}`);
    if (name === 'delegation') { if (result.delegations.includes(String(value))) throw new Error('Duplicate delegation'); result.delegations.push(String(value)); continue; }
    if (target.has(name)) throw new Error(`Duplicate ${flag}`);
    target.set(name, value);
  }
  if ([result.flags.has('grant'), result.flags.has('authorize'), result.flags.has('interactive')].filter(Boolean).length > 1) throw new Error('Supply one authorization selector');
  if (result.flags.has('format') && !['json', 'text'].includes(String(result.flags.get('format')))) throw new Error('Expected --format text|json');
  return result;
}
export const required = (args: RegistryArgs, name: string): string => {
  const value = args.flags.get(name);
  if (typeof value !== 'string' || !value) throw new Error(`Supply --${name}`);
  return value;
};
export function absolute(args: RegistryArgs, name: string): string {
  const value = required(args, name);
  if (!isAbsolute(value) || resolve(value) !== value) throw new Error(`--${name} must be a canonical absolute path`);
  return value;
}
export function onlyFlags(args: RegistryArgs, allowed: string[]): void {
  const common = ['format', 'json', 'dry-run'];
  for (const name of args.flags.keys()) if (![...allowed, ...common].includes(name)) throw new Error(`Flag --${name} is not allowed for this operation`);
}
export const shellCommand = (argv: readonly string[]) => argv.map(word => /^[A-Za-z0-9_@%+=:,./-]+$/.test(word)
  ? word : `'${word.replaceAll("'", "'\\''")}'`).join(' ');
