# Sourced by the other scripts. `opencode api` exits before a piped stdout
# drains, cutting responses at the 64 KiB pipe buffer; a file receives all of it.
api() {
  local out rc=0
  out=$(mktemp)
  opencode api "$@" >"$out" || rc=$?
  cat "$out"
  rm -f "$out"
  return "$rc"
}

# spawn.sh records each worker here, so a name outlives the caller's context.
DISPATCH_DIR=/tmp/opencode/dispatch

# Print the session ID for a worker given by name or session ID.
session_of() {
  if [[ $1 == ses_* ]]; then
    echo "$1"
  elif [[ -f $DISPATCH_DIR/$1.json ]]; then
    jq -r '.session' "$DISPATCH_DIR/$1.json"
  else
    echo "no worker $1: not a session ID, and no $DISPATCH_DIR/$1.json" >&2
    return 1
  fi
}
