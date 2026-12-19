// Lost root quorum requires a separate installation identity and new native role approval, never root recovery.
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { notRun } from './qualification-api.mjs';
export async function lostQuorum(ctx) {
  writeFileSync(join(ctx.staging, 'lost-quorum.md'), `Separate throwaway workspace exercise (not executed by this run):
1. Keep this installation, root and historical evidence intact. Do not delete trust state or reset acceptance.
2. In a separate disposable account/workspace, adopt a new software routine source with the normal all-subsystem flow.
3. Preprovision a distinct disposable root identity externally. Author/export/sign/attach/inspect/install a NEW version-1 root with #5013 and an independently checked pin.
4. Register the separately qualified hardware approval identity, enable strict floors, review reapproval inventory.
5. Request a fresh native role grant in that new workspace; PIN and touch again. Verify its v3 bundle from the new public anchors.
6. Verify old public evidence separately with its old anchors. It confers no authority in the new installation.
Reason: no authorized second root identity is provided; this run cannot claim lost-quorum recovery.
`, { mode: 0o600, flag: 'wx' });
  return notRun('SEPARATE_NEW_INSTALL_EXERCISE_DOCUMENTED');
}
