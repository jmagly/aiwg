// Cancel at the PIN prompt without a PIN login attempt or foreground signal.
import { failureCase } from './qualification-failure.mjs';
export const cancel = ctx => failureCase(ctx, 'cancel', 'CANCELLED', 'Confirm the native form, then press Enter at the empty PIN prompt. Do not enter a PIN or press Ctrl-C.');
