// Manual merge gate only; never opt in from a shared developer or CI account.
import { it } from 'vitest';

// In a fresh disposable OS account, with no real credentials, run:
// AIWG_DISPOSABLE_ACCOUNT_GATE=1 TMPDIR=/tmp nice -n 19 node tools/testing/run-default-lane.mjs test/unit/effects/host-registry/packaged-upgrade-real-account.test.ts
// This named placeholder fails closed until the integration owner supplies the
// old/new packed-tarball adoption journey against that disposable account.
it.skipIf(process.env.AIWG_DISPOSABLE_ACCOUNT_GATE !== '1')(
  'packaged-upgrade real-account merge gate (placeholder: disposable OS account required)',
  () => { throw new Error('Packaged-upgrade manual gate not implemented in this part; run the reviewed old/new tarball adoption journey in a disposable OS account.'); },
);
