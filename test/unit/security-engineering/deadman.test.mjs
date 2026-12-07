// Offline operator-library tests: every mutation is inside a disposable root.
import { afterEach, describe, expect, it } from 'vitest';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const library = resolve('agentic/code/frameworks/security-engineering/skills/host-hardening/scripts/lib-deadman.sh');
const temps = [];
afterEach(() => { for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function run(body, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aiwg-deadman-'));
  temps.push(dir);
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const executable = (name, script) => {
    const file = join(bin, name);
    writeFileSync(file, '#!/bin/bash\nset -eu\n' + script);
    chmodSync(file, 0o700);
    return file;
  };
  const timer = executable('fake-run', `
[[ $1 == --unit=aiwg-rb-* && $2 == --on-active=*s && -f $3 ]]
[[ \${ARM_FAIL:-0} == 0 ]] || exit 1
unit=\${1#--unit=}
printf '%s\\n' "$2" > "$FAKE_ROOT/delay"
printf loaded > "$FAKE_ROOT/$unit.load"
printf active > "$FAKE_ROOT/$unit.timer"
printf inactive > "$FAKE_ROOT/$unit.service"
`);
  const ctl = executable('fake-ctl', `
unit=\${2%.*}
case $1 in
  show)
    case $3 in
      --property=LoadState) cat "$FAKE_ROOT/$unit.load" ;;
      --property=ActiveState) cat "$FAKE_ROOT/$unit.\${2##*.}" ;;
      *) exit 1 ;;
    esac ;;
  stop)
    printf inactive > "$FAKE_ROOT/$unit.timer"
    [[ \${STOP_RACE:-0} == 0 ]] || printf activating > "$FAKE_ROOT/$unit.service"
    [[ \${STOP_EXPIRE:-0} == 0 ]] || printf 0 > "$TXN_ROOT/\${unit#aiwg-rb-}/deadline"
    [[ \${STOP_FAIL:-0} == 0 ]] || exit 1 ;;
  *) exit 1 ;;
esac
`);
  executable('date', '[[ $1 == +%s ]]\nprintf "%s\\n" "${FAKE_NOW:-1000}"\n');
  // Fail closed if implementation accidentally bypasses the injected commands.
  for (const name of ['systemd-run', 'systemctl', 'sudo', 'logger']) executable(name, 'exit 99\n');
  const result = spawnSync('/bin/bash', ['-c', `
set -euo pipefail
source "$LIBRARY"
cd "$FAKE_ROOT"
expire() {
  printf inactive > "$FAKE_ROOT/$TXN_UNIT.timer"
  printf active > "$FAKE_ROOT/$TXN_UNIT.service"
  local result=0
  bash "$TXN_DIR/rollback.sh" || result=$?
  printf inactive > "$FAKE_ROOT/$TXN_UNIT.service"
  return "$result"
}
# A bare ! command is exempt from Bash errexit, so assert rejection explicitly.
reject() { if "$@"; then echo "unexpected success: $*" >&2; exit 1; fi; }
${body}
`], { cwd: dir, encoding: 'utf8', timeout: 20_000, env: {
    ...process.env, TXN_ROOT: join(dir, 'txn'), SYSTEMD_RUN: timer, SYSTEMCTL: ctl,
    FAKE_ROOT: dir, LIBRARY: library, PATH: `${bin}:${process.env.PATH}`, ...options,
  } });
  expect(result.status, result.stderr || result.error?.message).toBe(0);
  return result.stdout.trim();
}

describe('host-hardening dead-man transactions', () => {
  it('arms in seconds before backup; expiry restores files, trees, symlinks and absent paths', () => {
    expect(run(`
printf original > "$PWD/config file"
chmod 640 "$PWD/config file"
mkdir tree; printf child > tree/child
ln -s missing link
txn_begin ssh 300
[[ $(stat -c %a "$TXN_DIR") == 700 && $(stat -c %u "$TXN_DIR") == "$EUID" ]]
[[ $(cat delay) == --on-active=300s && $(txn_status ssh) == pending ]]
txn_backup "$PWD/config file" "$PWD/new file" "$PWD/tree" "$PWD/link"
printf changed > 'config file'; chmod 600 'config file'
mkdir 'new file'; touch 'new file/child'
printf changed > tree/child
rm link; printf changed > link
expire
[[ $(cat 'config file') == original && $(stat -c %a 'config file') == 640 ]]
[[ ! -e 'new file' && $(cat tree/child) == child && $(readlink link) == missing ]]
[[ $(txn_status ssh) == rolled-back ]]
reject txn_confirm ssh
bash "$TXN_DIR/rollback.sh"
printf restored
`)).toBe('restored');
  });
  it('confirms by name from a fresh shell and keeps changes after the old callback fires', () => {
    run(`
printf original > config
txn_begin firewall 60
txn_backup "$PWD/config"
printf changed > config
bash -c 'source "$LIBRARY"; txn_confirm firewall'
[[ $(txn_status firewall) == confirmed ]]
reject bash "$TXN_DIR/rollback.sh"
[[ $(cat config) == changed ]]
reject txn_confirm firewall
txn_begin firewall 60
[[ $(txn_status firewall) == pending ]]
`);
  });
  it('refuses confirmation at the deadline even if the timer still appears live', () => {
    run(`
txn_begin ssh 10
export FAKE_NOW=1010
reject txn_confirm ssh
reject txn_backup "$PWD/absent"
reject txn_add_undo 'true'
[[ $(txn_status ssh) == pending ]]
expire
[[ $(txn_status ssh) == rolled-back ]]
`);
  });
  it.each(['timer', 'load', 'service'])('refuses confirmation if timer liveness fails at %s', kind => {
    run(`
txn_begin ssh 30
printf missing > "$FAKE_ROOT/$TXN_UNIT.${kind}"
reject txn_confirm ssh
[[ $(txn_status ssh) == pending ]]
expire
`);
  });
  it.each(['STOP_RACE', 'STOP_EXPIRE', 'STOP_FAIL'])('restores safely when stop races/fails: %s', flag => {
    run(`
printf original > config
txn_begin ssh 30
txn_backup "$PWD/config"
printf changed > config
export ${flag}=1
reject txn_confirm ssh
[[ $(txn_status ssh) == rolled-back && $(cat config) == original ]]
`);
  });
  it('runs undo commands in reverse numeric order after restoring paths', () => {
    expect(run(`
printf original > config
txn_begin ssh 30
txn_backup "$PWD/config"
for n in {0..11}; do txn_add_undo "[[ \\$(cat '$PWD/config') == original ]]; printf '%s ' '$n' >> '$PWD/order'"; done
printf changed > config
expire
cat order
`)).toBe('11 10 9 8 7 6 5 4 3 2 1 0');
  });
  it('records rollback failures and continues remaining undo steps', () => {
    run(`
txn_begin ssh 30
txn_add_undo "touch '$PWD/undo-ran'"
txn_add_undo 'false'
reject expire
[[ $(txn_status ssh) == failed && -e undo-ran ]]
reject txn_confirm ssh
`);
  });
  it('retains the first original on duplicate backup and rejects overlapping paths', () => {
    run(`
mkdir tree; printf original > tree/config
txn_begin ssh 30
txn_backup "$PWD/tree/config"
printf changed > tree/config
txn_backup "$PWD/tree/config"
reject txn_backup "$PWD/tree"
expire
[[ $(cat tree/config) == original ]]
`);
  });
  it('rejects invalid names, durations, paths and symlinked parents without escaping the root', () => {
    run(`
for name in '' ../escape 'a/b' 'bad.name' 'bad name'; do reject txn_begin "$name" 30; reject txn_status "$name"; reject txn_confirm "$name"; done
for seconds in 0 -1 1min 1.5 999999999999999999999999999; do reject txn_begin ssh "$seconds"; done
reject txn_backup "$PWD/config"
reject txn_add_undo true
txn_begin ssh 30
reject txn_begin ssh 30
mkdir target; ln -s target alias
for path in / // relative "$PWD/../escape" "$PWD/target/./x" "$TXN_ROOT" "$TXN_DIR" "$PWD" "$PWD/alias/x"; do reject txn_backup "$path"; done
reject txn_confirm absent
reject txn_confirm ../escape
[[ $(txn_status ssh) == pending ]]
expire
`);
  });
  it('serializes queued rollback and confirmation through the same lock', () => {
    run(`
printf original > config
txn_begin ssh 30
txn_backup "$PWD/config"
printf changed > config
exec {held}>"$TXN_ROOT/.lock"; flock -x "$held"
printf active > "$FAKE_ROOT/$TXN_UNIT.service"
bash "$TXN_DIR/rollback.sh" & rollback_pid=$!
bash -c 'source "$LIBRARY"; txn_confirm ssh' & confirm_pid=$!
flock -u "$held"
wait "$rollback_pid"
reject wait "$confirm_pid"
[[ $(txn_status ssh) == rolled-back && $(cat config) == original ]]
`);
  });
  it('records failed arming and permits retry without authorizing mutations', () => {
    run(`
export ARM_FAIL=1
reject txn_begin ssh 30
[[ $(txn_status ssh) == failed ]]
reject txn_backup "$PWD/config"
reject txn_confirm ssh
export ARM_FAIL=0
txn_begin ssh 30
expire
`);
  });
  it('refuses insecure or symlinked transaction storage', () => {
    run(`
mkdir -m 755 "$TXN_ROOT"
reject txn_begin ssh 30
rmdir "$TXN_ROOT"
mkdir -m 700 actual; ln -s "$PWD/actual" "$TXN_ROOT"
reject txn_begin ssh 30
`);
  });
  it('rejects overlap in both directions: a parent after a child and a child after a parent', () => {
    run(`
mkdir tree; printf original > tree/config
txn_begin ssh 30
txn_backup "$PWD/tree"
reject txn_backup "$PWD/tree/config"
txn_backup "$PWD/tree"
expire
[[ $(cat tree/config) == original ]]
`);
  });
  it('enforces the 64-character name and 8-digit duration limits at their boundaries', () => {
    run(`
ok64=$(printf 'a%.0s' {1..64}); bad65=$(printf 'a%.0s' {1..65})
txn_begin "$ok64" 99999999
[[ $(txn_status "$ok64") == pending ]]
reject txn_begin "$bad65" 30
reject txn_status "$bad65"
reject txn_begin ssh 100000000
`);
  });
  it('treats a rolling-back transaction as busy and lets the operator re-run an interrupted rollback', () => {
    run(`
printf original > config
txn_begin ssh 30
txn_backup "$PWD/config"
printf changed > config
printf rolling-back > "$TXN_DIR/state"
reject txn_begin ssh 30
reject txn_confirm ssh
[[ $(txn_status ssh) == rolling-back ]]
printf inactive > "$FAKE_ROOT/$TXN_UNIT.timer"
bash "$TXN_DIR/rollback.sh"
[[ $(txn_status ssh) == rolled-back && $(cat config) == original ]]
`);
  });
  it('allows the operator to re-run rollback after a failed rollback once the cause is fixed', () => {
    run(`
txn_begin ssh 30
txn_add_undo "[[ -e '$PWD/fixed' ]]"
reject expire
[[ $(txn_status ssh) == failed ]]
touch fixed
bash "$TXN_DIR/rollback.sh"
[[ $(txn_status ssh) == rolled-back ]]
txn_begin ssh 30
[[ $(txn_status ssh) == pending ]]
expire
`);
  });
  it('refuses to load a transaction whose unit record or directory has been tampered with', () => {
    run(`
txn_begin unitswap 30
printf 'aiwg-rb-someone-else\\n' > "$TXN_DIR/unit"
reject txn_status unitswap
reject txn_confirm unitswap
txn_begin linked 30
real=$TXN_DIR
mv "$real" "$real.real"; ln -s "$real.real" "$real"
reject txn_status linked
reject txn_confirm linked
`);
  });
});
