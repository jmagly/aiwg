// Disposable child owns only the synthetic Bitwarden state lease until the crash test kills it.
import { acquireOwnerLock } from '../../../src/utils/owner-lock.mjs';
const lease = await acquireOwnerLock(process.argv[2]);
process.send?.({ ready: true, generation: lease.generation });
setInterval(() => {}, 1000);
