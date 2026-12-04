// Publish real fixture metadata without testing storage durability on every breaker transition.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// These private, non-adversarial fixtures assert recovery, not the production
// publisher's fsync/rename contract. The capture owner still seals each attempt
// through the production publisher; publisher and path-safety tests use it too.
export async function publishRecoveryFixtureRecord(runDir, name, record) {
  await writeFile(join(runDir, name), `${JSON.stringify(record)}\n`, { mode: 0o600 });
}
