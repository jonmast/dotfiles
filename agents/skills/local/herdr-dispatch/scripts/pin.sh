#!/usr/bin/env bash
# Pin a session to a tier's model and variant, verify it took, and print the model.
set -euo pipefail
source "$(dirname "$0")/api.sh"

tiers='flash-high|flash-max|opus-medium|opus-high|fable-medium|fable-high'
[[ $# -eq 2 ]] || { echo "usage: pin.sh <worker> <$tiers>" >&2; exit 2; }
sid=$(session_of "$1")
tier=$2
[[ $tier =~ ^($tiers)$ ]] || { echo "pin.sh: unknown tier '$tier'" >&2; exit 2; }
case $tier in
  flash-*) provider=opencode-bifrost-go id=deepseek-v4.1-flash ;;
  opus-*) provider=bifrost-claude id=claude-opus-5-5 ;;
  fable-*) provider=bifrost-claude id=claude-fable-5-2 ;;
esac
api get /api/model | jq -e --arg p "$provider" --arg i "$id" '.data | any(.providerID == $p and .id == $i)' >/dev/null ||
  { echo "pin.sh: $provider/$id, for tier $tier, is not available" >&2; exit 1; }

model=$(jq -nc --arg p "$provider" --arg i "$id" --arg v "${tier#*-}" '{providerID: $p, id: $i, variant: $v}')
api post "/api/session/$sid/model" --data "{\"model\":$model}" >/dev/null

got=$(api get "/api/session/$sid" | jq -c '.data.model')
if ! jq -e --argjson want "$model" '. == $want' <<<"$got" >/dev/null; then
  echo "pin.sh: $sid is on $got, wanted $model" >&2
  exit 1
fi
echo "$got"
