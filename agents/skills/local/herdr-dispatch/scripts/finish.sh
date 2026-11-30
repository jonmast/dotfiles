#!/usr/bin/env bash
# Free a worker: remove its Herdr worktree, which closes its workspace, and drop
# its record. The branch and the opencode session stay. Herdr refuses a worktree
# with uncommitted changes; the worker commits or discards them first.
set -euo pipefail
source "$(dirname "$0")/api.sh"

[[ $# -eq 1 && $1 != ses_* ]] || { echo "usage: finish.sh <worker name>" >&2; exit 2; }
record=$DISPATCH_DIR/$1.json
[[ -f $record ]] || { echo "finish.sh: no worker $1 in $DISPATCH_DIR" >&2; exit 2; }

herdr worktree remove --workspace "$(jq -r '.workspace_id' "$record")" >/dev/null
jq -c '{finished: .name, branch}' "$record"
rm -f "$record"
