// Route frozen registrations to their owning validator without bypassing hardware qualification.
import { onlyFlags, required, type RegistryArgs } from './arguments.js';
import { readRegistrationRecord } from './registration-input.js';
import { parseProtectedJson } from './json.mjs';
import { objectDigest, type PreparedOperation } from './operation.js';
import { prepareRegistration, recheckRegistration, verifyRegistrationSource } from './registration.js';
import { prepareSourceRegistration, recheckSourceRegistration, validateSourceRegistration, verifySourceRegistration } from './source-registration.js';
import { projectControlPath } from '../../config/project-artifacts.js';

export function isHardwareRegistration(prepared: PreparedOperation): boolean {
  const changed = prepared.registry.providers.filter(provider =>
    objectDigest(provider) !== objectDigest(prepared.view?.registry.providers.find(old => old.id === provider.id) ?? null));
  if (changed.length) return changed.some(provider => provider.kind === 'hardware');
  // Existing hardware tool plans freeze both trust inputs. Shared source tools are checked by their consuming provider.
  return ['artifact-trust-root.json', 'artifact-trust-state.json'].every(name => prepared.plan.inputPreimages.some(input =>
    input.path === projectControlPath(prepared.project.workspace.path, `security/${name}`)));
}

export async function prepareRegisteredRecord(args: RegistryArgs, reader = readRegistrationRecord): Promise<PreparedOperation> {
  onlyFlags(args, ['workspace', 'record-kind', 'record-file', 'expected-registry-digest', 'interactive', 'grant', 'authorize']);
  if (args.groups.length || args.delegations.length) throw new Error('SOURCE_REGISTRATION_GROUP_REFUSED');
  const kind = required(args, 'record-kind');
  const bytes = reader(args);
  if (kind === 'provider' || kind === 'tool') {
    const record = parseProtectedJson(bytes);
    if (record && typeof record === 'object' && ('kind' in record && record.kind === 'hardware'
      || kind === 'tool' && 'path' in record && typeof record.path === 'string' && /\/libykcs11\.so(?:\.[0-9]+)*$/.test(record.path))) {
      return prepareRegistration(args, bytes);
    }
  }
  return prepareSourceRegistration(args, bytes);
}

export async function recheckRegisteredRecord(prepared: PreparedOperation, recovery = false): Promise<void> {
  if (isHardwareRegistration(prepared)) await recheckRegistration(prepared);
  else if (recovery) validateSourceRegistration(prepared);
  else await recheckSourceRegistration(prepared);
}

export async function verifyRegisteredRecord(prepared: PreparedOperation): Promise<void> {
  if (isHardwareRegistration(prepared)) await verifyRegistrationSource(prepared);
  else await verifySourceRegistration(prepared);
}
