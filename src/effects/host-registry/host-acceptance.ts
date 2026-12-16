// In-process host handles require local acceptance; explicit embedding/test handles do not select production keys.
import type { EffectLedger } from '../ledger.js';
const local = new WeakSet<EffectLedger>();
export function bindHostAcceptance(ledger: EffectLedger, required: boolean): EffectLedger { if (required) local.add(ledger); return ledger; }
export function requiresHostAcceptance(ledger: EffectLedger): boolean { return local.has(ledger); }
