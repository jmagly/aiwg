#!/usr/bin/env bash
# Manual disposable-account evidence only; no production key or Keychain reads.
set -euo pipefail
if [[ ${1:-} == --help && $# == 1 ]]; then
  echo 'Usage: macos-signing-qualification.sh --disposable-account-confirmed --evidence-dir ABS'
  echo 'Run only in an OS-created disposable macOS account. Signing remains refused until qualified.'
  exit 0
fi
confirmed=false
evidence_dir=''
while [[ $# -gt 0 ]]; do
  case "$1" in
    --disposable-account-confirmed) [[ $confirmed == false ]] || exit 2; confirmed=true; shift ;;
    --evidence-dir) [[ $# -ge 2 && -z $evidence_dir ]] || exit 2; evidence_dir=$2; shift 2 ;;
    *) echo 'MACOS_QUALIFICATION_REFUSED: unknown or duplicate flag' >&2; exit 2 ;;
  esac
done
if [[ $confirmed != true || $evidence_dir != /* ]]; then
  echo 'MACOS_QUALIFICATION_REFUSED: --disposable-account-confirmed and --evidence-dir ABS required' >&2
  exit 2
fi
if [[ $(uname -s) != Darwin ]]; then
  echo 'MACOS_QUALIFICATION_REFUSED: disposable macOS account required' >&2
  exit 2
fi
node_executable=$(command -v node)
exec /usr/bin/env -i PATH=/usr/bin:/bin:/usr/sbin:/sbin "$node_executable" "$(dirname "$0")/macos-signing-qualification.mjs" "--disposable-account-confirmed" "$evidence_dir"
