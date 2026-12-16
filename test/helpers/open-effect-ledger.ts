// Explicit synthetic ledger construction for tests; the production public API exposes no implicit genesis opener.
import { EffectLedger, type OpenEffectLedgerOptions } from '../../src/effects/ledger.js';
export const openEffectLedger = (options: OpenEffectLedgerOptions): EffectLedger => new EffectLedger(options);
