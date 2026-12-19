// Withhold touch until the existing bounded signer deadline expires.
import { failureCase } from './qualification-failure.mjs';
export const deadline = ctx => failureCase(ctx, 'deadline', 'TIMEOUT', 'Confirm the native form; enter the correct PIN once. Do not touch or remove the token. Wait for the signer deadline (up to 90 seconds).');
