// Withhold touch until the token's touch wait or the bounded signer deadline expires, whichever comes first.
import { failureCase } from './qualification-failure.mjs';
export const deadline = ctx => failureCase(ctx, 'deadline', 'TIMEOUT', 'Confirm the native form; enter the correct PIN once. Do not touch or remove the token. Wait until the token stops blinking or the signer deadline passes (the token usually stops waiting after about 15 seconds; the deadline is at most 90 seconds).');
