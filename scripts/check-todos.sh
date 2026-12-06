#!/usr/bin/env bash
# Fails when a TODO, FIXME, XXX or HACK marker has no issue reference
# (ADR-0001 §4). Allowed forms: TODO(BORG-123) and TODO(#123).
#
# Scans every tracked or new, non-ignored file. Skips this script and the ADR
# that defines the rule, since both name the markers.
set -euo pipefail

cd "$(git rev-parse --show-toplevel)"

markers='\b(TODO|FIXME|XXX|HACK)\b'
referenced='\b(TODO|FIXME|XXX|HACK)\((BORG-[0-9]+|#[0-9]+)\)'

violations=$(
  git ls-files -z --cached --others --exclude-standard -- \
    ':!:scripts/check-todos.sh' \
    ':!:docs/adr/0001-monorepo-layout-and-toolchain.md' |
    xargs -0 grep -I -n -H -E "$markers" -- 2>/dev/null |
    grep -v -E "^[^:]+:[0-9]+:.*$referenced" || true
)

if [[ -n "$violations" ]]; then
  echo "check-todos: markers need an issue reference, e.g. TODO(BORG-123):" >&2
  echo "$violations" >&2
  exit 1
fi
echo "check-todos: ok"
