// Exactly one opted-in wrong PIN with an explicit remaining-retries review; never test lockout.
import { failureCase } from './qualification-failure.mjs';
import { notRun, requireCase } from './qualification-api.mjs';
export async function wrongPinOnce(ctx) {
  if (!ctx.options['test-wrong-pin-once']) return notRun('OPERATOR_DID_NOT_OPT_IN');
  const metadata = (ctx.vendor ?? (argv => ctx.execute(ctx.ykman, argv)))(['--device', ctx.options['device-serial'], 'piv', 'info']);
  const counter = /^PIN tries remaining:\s*([0-9]+)(?:\/([0-9]+))?\s*$/mi.exec(metadata.stdout);
  const retries = Number(counter?.[1]), maximum = Number(counter?.[2] ?? counter?.[1]);
  requireCase(metadata.status === 0 && retries >= 3 && retries <= maximum, 'PIV_RETRY_BUDGET_UNAVAILABLE');
  await ctx.confirm(`Wrong PIN risks lockout. Public retry counter is ${retries}. Exactly one attempt; never drain retries.`, 'one-wrong-pin');
  return failureCase(ctx, 'wrong-pin-once', 'PIN_INVALID', 'Confirm the native form; enter ONE deliberately wrong PIN. Do not retry. This is the only wrong-PIN attempt.');
}
