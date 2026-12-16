// Direct Vitest invocations retain the same mandatory availability check as the npm lane.
import { assertHostIsolation } from './host-registry-account-bwrap.mjs';
export default async function setup() { await assertHostIsolation(); }
