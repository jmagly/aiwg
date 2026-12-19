// Remove only the disposable device before satisfying the touch request.
import { failureCase } from './qualification-failure.mjs';
export const remove = ctx => failureCase(ctx, 'remove', 'DEVICE_MISSING', 'Confirm the native form; enter the correct PIN once, then remove the disposable token before touch. Do not touch it.');
