// Hardware-successor historical verification remains open when no second qualified identity is supplied.
import { notRun } from './qualification-api.mjs';
export const historicalVerification = () => notRun('SECOND_AUTHORIZED_IDENTITY_NOT_PRESENT');
