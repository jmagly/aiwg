// Registry §9.3 supplies no successor-slot flag; a distinct authorized identity is an explicit separate exercise.
import { notRun } from './qualification-api.mjs';
export const successor = () => notRun('SECOND_AUTHORIZED_IDENTITY_NOT_PRESENT');
