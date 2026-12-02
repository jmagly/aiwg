#!/usr/bin/env bash
# Operator-only Bash library; source as root on a systemd Linux host.
# Requires GNU coreutils, flock, Bash, systemd-run and systemctl. Not an AIWG apply tool.
# txn_begin NAME SECONDS; txn_backup ABSOLUTE_PATH [...]; txn_add_undo 'COMMAND';
# change -> verify access/health from a second session -> txn_confirm NAME.
# txn_status NAME loads the named transaction (also for backup/undo in a new shell).
# TXN_ROOT and SYSTEMD_RUN are injectable; SYSTEMCTL is injectable for offline tests.
# Defaults require root. Test roots must be private and owned by the invoking UID.
# Use trusted, stable ancestors for TXN_ROOT and backup paths; do not move them,
# share mutable trees, or allow concurrent writers during the transaction.
# Undo commands are trusted operator shell code, executed as root at rollback.
# Retain transaction directories for recovery/audit; no automatic cleanup is done.
# Adapted from the BT6 workspace lib-deadman.sh (bt6-ops #44).
TXN_ROOT=${TXN_ROOT:-/root/aiwg-hardening/txn}
SYSTEMD_RUN=${SYSTEMD_RUN:-systemd-run}
SYSTEMCTL=${SYSTEMCTL:-systemctl}
_TXN_ROLLBACK_SOURCE=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/rollback.sh

_txn_state() { printf '%s\n' "$2" > "$1/state.tmp" && mv -f -- "$1/state.tmp" "$1/state"; }
_txn_name() { [[ ${1:-} =~ ^[a-zA-Z0-9_-]{1,64}$ ]]; }
_txn_root() {
  [[ $TXN_ROOT == /* && $TXN_ROOT != / && $TXN_ROOT == "$(realpath -ms -- "$TXN_ROOT")" && ! -L $TXN_ROOT ]] || return 1
  if [[ -e $TXN_ROOT ]]; then
    [[ -d $TXN_ROOT && $(stat -c %u -- "$TXN_ROOT") == "$EUID" && $(stat -c %a -- "$TXN_ROOT") == 700 ]] || return 1
  fi
}
_txn_load() {
  _txn_name "${1:-}" && _txn_root || return 1
  TXN_DIR=$(cat -- "$TXN_ROOT/$1.current" 2>/dev/null) || return 1
  [[ $TXN_DIR == "$TXN_ROOT/$1."* && ${TXN_DIR##*/} != *'/'* &&
     $(dirname -- "$TXN_DIR") == "$TXN_ROOT" && -d $TXN_DIR && ! -L $TXN_DIR ]] || return 1
  TXN_UNIT=$(cat -- "$TXN_DIR/unit") || return 1
  [[ $TXN_UNIT == "aiwg-rb-${TXN_DIR##*/}" ]]
}
_txn_selected() {
  local selected=${TXN_DIR:-} name
  name=${selected##*/}; name=${name%.*}
  _txn_load "$name" && [[ $TXN_DIR == "$selected" ]]
}
_txn_timer_live() {
  [[ $("$SYSTEMCTL" show "$TXN_UNIT.timer" --property=LoadState --value) == loaded ]] &&
  [[ $("$SYSTEMCTL" show "$TXN_UNIT.timer" --property=ActiveState --value) == active ]] &&
  [[ $("$SYSTEMCTL" show "$TXN_UNIT.service" --property=ActiveState --value) == inactive ]]
}
_txn_before_deadline() {
  local deadline
  deadline=$(cat -- "$TXN_DIR/deadline") && [[ $deadline =~ ^[0-9]+$ ]] && (( $(date +%s) < deadline ))
}
_txn_pending() {
  [[ $(cat -- "$TXN_DIR/state") == pending ]] && _txn_before_deadline && _txn_timer_live
}
_txn_path() {
  local path=$1 parent
  # Reject aliases/root and transaction storage, including their ancestors.
  [[ $path == /* && $path != / && $path == "$(realpath -ms -- "$path")" ]] || return 1
  [[ $path != "$TXN_ROOT" && $path != "$TXN_ROOT/"* && $TXN_ROOT != "$path/"* ]] || return 1
  parent=$(dirname -- "$path")
  [[ $(realpath -m -- "$parent") == "$parent" ]]
}

txn_begin() {
  [[ $# == 2 ]] && _txn_name "$1" && [[ $2 =~ ^[1-9][0-9]{0,7}$ ]] && _txn_root || return 1
  _txn_begin "$1" "$2" && _txn_load "$1"
}
_txn_begin() (
  local name=$1 seconds=$2 old lock
  umask 077
  mkdir -p -- "$TXN_ROOT" && chmod 700 -- "$TXN_ROOT" || return 1
  exec {lock}>"$TXN_ROOT/.lock" && flock -x "$lock" || return 1
  if [[ -e $TXN_ROOT/$name.current ]]; then
    _txn_load "$name" || return 1
    old=$(cat -- "$TXN_DIR/state") || return 1
    case $old in pending|rolling-back) echo "transaction $name: $old" >&2; return 1;; esac
  fi
  TXN_DIR=$(mktemp -d "$TXN_ROOT/$name.XXXXXXXX") || return 1
  TXN_UNIT="aiwg-rb-${TXN_DIR##*/}"
  printf '%s\n' "$TXN_UNIT" > "$TXN_DIR/unit" &&
    mkdir -- "$TXN_DIR/backups" "$TXN_DIR/undo" &&
    cp -- "$_TXN_ROLLBACK_SOURCE" "$TXN_DIR/rollback.sh" &&
    chmod 700 -- "$TXN_DIR/rollback.sh" &&
    printf '%s\n' "$(( $(date +%s) + seconds ))" > "$TXN_DIR/deadline" &&
    _txn_state "$TXN_DIR" pending || return 1
  printf '%s\n' "$TXN_DIR" > "$TXN_ROOT/$name.current.tmp" &&
    mv -f -- "$TXN_ROOT/$name.current.tmp" "$TXN_ROOT/$name.current" || return 1
  if ! "$SYSTEMD_RUN" --unit="$TXN_UNIT" --on-active="${seconds}s" "$TXN_DIR/rollback.sh" >/dev/null || ! _txn_pending; then
    _txn_state "$TXN_DIR" failed
    echo "failed to arm transaction $name; do not change the host" >&2
    return 1
  fi
)

txn_backup() (
  [[ $# -gt 0 ]] && _txn_selected || return 1
  local path item saved n lock duplicate
  umask 077
  exec {lock}>"$TXN_ROOT/.lock" && flock -x "$lock" && _txn_selected && _txn_pending || return 1
  for path in "$@"; do
    _txn_path "$path" || return 1
    duplicate=0; n=0
    for item in "$TXN_DIR"/backups/*; do
      [[ -d $item ]] || continue
      IFS= read -r -d '' saved < "$item/path" || return 1
      [[ $saved != "$path" ]] || duplicate=1
      # Overlapping trees cannot be restored independently in arbitrary order.
      [[ $saved != "$path/"* && $path != "$saved/"* ]] || return 1
      ((n+=1))
    done
    (( duplicate == 0 )) || continue
    item="$TXN_DIR/backup.tmp"
    rm -rf -- "$item" && mkdir -- "$item" && printf '%s\0' "$path" > "$item/path" || return 1
    if [[ -e $path || -L $path ]]; then
      cp -a -- "$path" "$item/original" || return 1
    else
      touch -- "$item/absent" || return 1
    fi
    mv -- "$item" "$TXN_DIR/backups/$n" || return 1
  done
)

txn_add_undo() (
  [[ $# == 1 && -n $1 ]] && _txn_selected || return 1
  local n=0 item lock
  umask 077
  exec {lock}>"$TXN_ROOT/.lock" && flock -x "$lock" && _txn_selected && _txn_pending || return 1
  for item in "$TXN_DIR"/undo/*; do [[ ! -f $item ]] || ((n+=1)); done
  printf '%s\n' "$1" > "$TXN_DIR/undo.tmp" && mv -- "$TXN_DIR/undo.tmp" "$TXN_DIR/undo/$n"
)

txn_confirm() (
  [[ $# == 1 ]] && _txn_load "$1" || return 1
  local lock
  exec {lock}>"$TXN_ROOT/.lock" && flock -x "$lock" && _txn_load "$1" || return 1
  if ! _txn_pending; then
    echo "transaction $1 is not pending with a live timer before its deadline" >&2
    return 1
  fi
  # Stop the timer under the rollback lock, then check for an already queued service.
  if "$SYSTEMCTL" stop "$TXN_UNIT.timer" && _txn_before_deadline &&
      [[ $("$SYSTEMCTL" show "$TXN_UNIT.service" --property=ActiveState --value) == inactive ]] &&
      _txn_state "$TXN_DIR" confirmed; then
    return 0
  fi
  # If stopping consumed the deadline or failed ambiguously, restore now as well
  # as allowing any queued rollback to proceed. Never strand an unarmed change.
  flock -u "$lock"
  bash "$TXN_DIR/rollback.sh"
  return 1
)

txn_status() { [[ $# == 1 ]] && _txn_load "$1" && cat -- "$TXN_DIR/state"; }
