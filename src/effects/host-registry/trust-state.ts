import type { TrustRootKind } from '../../security/trust-setup-guidance.js';
import { bootstrapCurrentTrustRoot } from './current-root.js';
// State-only reconciliation never accepts another root or discards channel/time/version evidence.
import { parseTrustState, sha256, canonicalJson, type ArtifactTrustState } from '../../security/artifact-trust.js';
import { parsePublicJson } from '../../security/trust-public-io.js';
export function repairedState(rootBytes: Buffer, states: Buffer[], whichRoot: TrustRootKind, now = new Date().toISOString()): ArtifactTrustState {
  const initial = bootstrapCurrentTrustRoot(rootBytes, sha256(rootBytes), whichRoot, now).state;
  let trusted = Date.parse(initial.trustedTime);
  for (const bytes of states) {
    parsePublicJson(bytes);
    const state = parsePublicTrustState(bytes);
    if (state.rootVersion > initial.rootVersion) throw new Error('STATE_VERSION_FLOOR: restore the matching highest-version root or a valid signed forward transition');
    const observed = Date.parse(state.trustedTime);
    if (observed > Date.parse(now)) throw new Error('TRUSTED_TIME_ROLLBACK');
    trusted = Math.max(trusted, observed);
    for (const [key, channel] of Object.entries(state.channels)) {
      if (Date.parse(channel.verifiedAt) > Date.parse(now)) throw new Error('TRUSTED_TIME_ROLLBACK');
      if (initial.channels[key] && canonicalJson(initial.channels[key]) !== canonicalJson(channel)) throw new Error('STATE_CHANNEL_CONFLICT');
      initial.channels[key] = channel;
    }
  }
  initial.trustedTime = new Date(trusted).toISOString();
  return initial;
}

export function parsePublicTrustState(bytes: Uint8Array): ArtifactTrustState {
  parsePublicJson(bytes);
  try { return parseTrustState(bytes); } catch { throw new Error('TRUST_STATE_INVALID'); }
}
