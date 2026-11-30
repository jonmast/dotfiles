#!/usr/bin/env bash
# Send stdin as a worker's next turn. Returns once the message is recorded, so
# a wait.sh started afterwards cannot see the previous turn's idle.
set -euo pipefail
source "$(dirname "$0")/api.sh"

[[ $# -eq 1 ]] || { echo "usage: prompt.sh <worker> < prompt.txt" >&2; exit 2; }
sid=$(session_of "$1")
text=$(cat)
[[ -n $text ]] || { echo "prompt.sh: empty prompt on stdin" >&2; exit 2; }

api post "/api/session/$sid/prompt" --data "$(jq -nc --arg t "$text" '{text: $t}')" |
  jq -c '{message: .data.id}'
