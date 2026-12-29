#!/usr/bin/env bash
# Deploys one commit: ./deploy.sh <sha>, or as the forced command of the deploy
# SSH key, with the SHA as the SSH command. That input is untrusted: never print
# it, and use it only once it has matched a full commit hash.
# The worker runs detached, so a dropped connection cannot stop it halfway. Its
# output goes to logs/deploy/; only its status lines are printed here, because
# the Actions log is public.
# Exit: the worker's own code (0, 10, 20 or 30), or 10 if it was not started.
set -uo pipefail

KEEP=20

refuse() {
  echo "Refused: $*"
  exit 10
}

is_sha() {
  local LC_ALL=C
  [[ $1 =~ ^[0-9a-f]{40}$ ]]
}

# Takes files named by time, oldest first.
prune() {
  local files=("$@")
  (($# <= KEEP)) || rm -f -- "${files[@]:0:$#-KEEP}"
}

main() {
  local sha=${SSH_ORIGINAL_COMMAND-${1-}}
  is_sha "$sha" || refuse "expected a full commit SHA"

  local root logs name work pid
  root=$(cd "$(dirname "$0")" && pwd) || refuse "cannot open the app folder"
  logs=$root/logs/deploy
  name=$logs/$(date -u +%Y%m%dT%H%M%S.%NZ)-${sha:0:7}
  # owner only, without changing the umask the checkout and the build run under
  { mkdir -p "$logs" && (umask 077 && : >"$name.log" && : >"$name.status"); } 2>/dev/null ||
    refuse "cannot create the log files"
  prune "$logs"/*.log
  prune "$logs"/*.status

  # a copy, so the checkout cannot change the worker or its helper while they run
  work=$(mktemp -d 2>/dev/null) || refuse "cannot create a temporary folder"
  cp "$root/scripts/deploy-run.sh" "$root/scripts/deploy-status.mjs" "$work/" 2>/dev/null || {
    rm -rf -- "$work"
    refuse "cannot copy the deploy worker"
  }

  # its own session, so a hangup does not reach it; the wrapper removes the copy
  APP_ROOT=$root DEPLOY_STATUS_FILE=$name.status setsid --wait bash -c \
    'bash "$0/deploy-run.sh" "$1"; code=$?; rm -rf -- "$0"; exit "$code"' \
    "$work" "$sha" </dev/null >>"$name.log" 2>&1 &
  pid=$!

  # tail reads once more after the worker ends, so the last line is printed too
  tail -n +1 -f -s 0.2 --pid="$pid" "$name.status" 2>/dev/null
  # the worker's code, even if tail failed because the connection is gone
  wait "$pid"
}

# read in full before running, so an updated checkout cannot change it mid-run
main "$@"; exit
