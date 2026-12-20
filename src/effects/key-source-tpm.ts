// Parse systemd v259 credential framing before bounded, UID-authenticated unseal.
import { createHash } from 'node:crypto';
import type { HostProvider, HostParsedTpmProfile } from './host-registry/schema-types.js';
import type { SourceCommand } from './key-source-process.js';
import { SourceLifetime } from './key-source-lifetime.js';
import { sourceFailure } from './key-source-errors.js';
export type TpmSource = Extract<HostProvider, { kind: 'tpm-credential' }>;
const sealId = 'ef4ac13679a9480ea7db68897f9f165d';
export function inspectSystemdCredential(input: Buffer) {
  if (!input.length || input.length > 1024 * 1024) throw sourceFailure('oversized');
  let bytes: Buffer | undefined;
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(input).replace(/[\r\n\t ]/g, '');
    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(text)) throw sourceFailure('malformed');
    bytes = Buffer.from(text, 'base64');
    if (bytes.toString('base64') !== text || bytes.length < 104) throw sourceFailure('malformed');
    if (bytes.subarray(0, 16).toString('hex') !== sealId) throw sourceFailure('unsupported-profile');
    // encrypted_credential_header, padded IV, tpm2_credential_header, padded scope header.
    if (bytes.readUInt32LE(16) !== 32 || bytes.readUInt32LE(20) !== 1
      || bytes.readUInt32LE(24) !== 12 || bytes.readUInt32LE(28) !== 16) throw sourceFailure('unsupported-profile');
    const blobSize = bytes.readUInt32LE(60), policySize = bytes.readUInt32LE(64);
    if (!blobSize || policySize !== 32) throw sourceFailure('unsupported-profile');
    const scopeOffset = Math.ceil((68 + blobSize + policySize) / 8) * 8;
    if (scopeOffset + 8 + 16 >= bytes.length) throw sourceFailure('malformed');
    if (bytes.subarray(44, 48).some(b => b !== 0)
      || bytes.subarray(68 + blobSize + policySize, scopeOffset).some(b => b !== 0)) throw sourceFailure('malformed');
    return { sealId: 'ef4ac136-79a9-480e-a7db-68897f9f165d' as const,
      pcrMask: bytes.readBigUInt64LE(48).toString(), pcrBank: bytes.readUInt16LE(56),
      primaryAlgorithm: bytes.readUInt16LE(58), scopeFlags: bytes.readBigUInt64LE(scopeOffset).toString() };
  } catch (error) {
    if (error && typeof error === 'object' && 'reason' in error) throw error;
    throw sourceFailure('malformed');
  } finally { bytes?.fill(0); }
}
export function parseTpmProfile(input: Buffer): HostParsedTpmProfile {
  const header = inspectSystemdCredential(input);
  if (header.pcrMask !== '128' || header.pcrBank !== 0x0b || header.scopeFlags !== '7'
    || ![0x01, 0x23].includes(header.primaryAlgorithm)) throw sourceFailure('unsupported-profile');
  return { profileId: 'systemd259-user-host-tpm2-pcr7-sha256.v1', sealId: header.sealId,
    scopeFlags: '7', seal: 'host+tpm2', scope: 'user', pcrBank: 'sha256', pcrMask: '128' };
}
export interface TpmInputs {
  readBlob?(): Promise<Buffer>;
  accountUid?(): number;
  toolPath(ref: string): string;
  environment: NodeJS.ProcessEnv;
  run(command: SourceCommand): Promise<Buffer>;
  preflight(): Promise<void>;
}
export async function readTpmSource(provider: TpmSource, io: TpmInputs, life: SourceLifetime): Promise<Buffer> {
  if (!io.readBlob || !io.accountUid || provider.uid !== io.accountUid()) throw sourceFailure('configuration');
  const blob = await life.run(io.readBlob);
  try {
    if (`sha256:${createHash('sha256').update(blob).digest('hex')}` !== provider.blobDigest) throw sourceFailure('malformed');
    const actual = parseTpmProfile(blob);
    if (Object.entries(actual).some(([key, value]) => provider.parsedProfile[key as keyof HostParsedTpmProfile] !== value)) throw sourceFailure('unsupported-profile');
    await life.run(io.preflight);
    let output: Buffer;
    try {
      output = await life.run(() => io.run({ executable: io.toolPath(provider.toolRef),
        args: ['--user', `--uid=${provider.uid}`, `--name=${provider.name}`, '--refuse-null', '--newline=no', '--no-ask-password', 'decrypt', '-', '-'],
        env: io.environment, stdin: blob, signal: life.controller.signal, timeoutMs: Math.min(2000, life.remaining), maxBytes: 65 }));
    } catch (error) {
      if (error && typeof error === 'object' && 'reason' in error && error.reason === 'source-manager-refused') throw sourceFailure('unseal-failed');
      throw error;
    }
    try { await life.run(io.preflight); return output; } catch (error) { output.fill(0); throw error; }
  } finally { blob.fill(0); }
}
