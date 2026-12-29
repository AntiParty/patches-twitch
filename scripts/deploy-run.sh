#!/usr/bin/env bash
# Deploys one commit of the bot and rolls back if it does not come up healthy.
# Usage: APP_ROOT=<dir> DEPLOY_STATUS_FILE=<file> deploy-run.sh <sha>
# Exit: 0 deployed or nothing to do, 10 refused, 20 rolled back, 30 rollback failed.
#
# The repo and its Actions logs are public: never print .env values, health
# bodies or `pm2 jlist` output. No `set -e`; failures are returned explicitly.
set -uo pipefail

HERE=$(cd "$(dirname "$0")" && pwd)
HELPER="$HERE/deploy-status.mjs"

CHECKS=(web bot)
declare -A APP=([web]=finalsrr-server [bot]=finalsrr-bot)
declare -A URL=([web]=http://127.0.0.1:3000/health [bot]=http://127.0.0.1:4000/health)
PACKAGES=(. frontend-react)
FRONTEND=frontend-react
MARKER=data/.deploy-in-progress

declare -A skip_app=() skip_health=() attempted=() counts_before_update=()
target="" rollback_to="" resumed="" restarted="" swapped="" had_dist="" reason="" already_failing=""
webhook_url="" control_secret=""

step() {
  printf '%s\n' "$*" >>"$DEPLOY_STATUS_FILE"
  printf '%s\n' "$*"
}

refuse() {
  step "Refused: $*"
  exit 10
}

now_ms() { date +%s%3N; }
deadline_in() { awk -v now="$(now_ms)" -v s="$1" 'BEGIN { printf "%.0f", now + s * 1000 }'; }

# --- reading the server ------------------------------------------------------

read_env() { node "$HELPER" env "$1" <.env; }

# Prints "<status> <restart count>". fd 9 is the lock: a PM2 daemon must not inherit it.
# One bad jlist reads as "missing", so ask again before believing it.
app_state() {
  local try state
  for try in 1 2 3; do
    state=$(pm2 jlist 9>&- 2>/dev/null | node "$HELPER" pm2 "$1")
    [[ -z $state || ${state% *} == missing ]] || break
    ((try == 3)) || sleep "$poll_seconds"
  done
  printf '%s\n' "$state"
}

# Prints ok, starting or failing. The secret goes on stdin to stay out of `ps`.
health() {
  if [[ $1 == bot ]]; then
    printf 'x-bot-control-secret: %s\n' "$control_secret" |
      curl -s --noproxy '*' --max-time 5 -H @- "${URL[bot]}" 2>/dev/null
  else
    curl -s --noproxy '*' --max-time 5 "${URL[web]}" 2>/dev/null
  fi | node "$HELPER" health "$1"
}

# --- before anything changes -------------------------------------------------

acquire_lock() {
  mkdir -p data || refuse "cannot create the data folder"
  exec 9>data/.deploy.lock || refuse "cannot open the lock file"
  flock -n 9 || refuse "another deploy is running"
}

check_server() {
  [[ ! -e data/.STANDBY ]] || refuse "this is the standby server (data/.STANDBY)"

  local check state
  for check in "${CHECKS[@]}"; do
    state=$(app_state "${APP[$check]}")
    case ${state% *} in
      "" | missing) refuse "${APP[$check]} is not in PM2" ;;
      stopped) refuse "${APP[$check]} is stopped" ;;
    esac
  done

  [[ $(git symbolic-ref --quiet --short HEAD) == main ]] || refuse "the server is not on branch main"
  local edited
  edited=$(git status --porcelain --untracked-files=no) || refuse "cannot read git status"
  [[ -z $edited ]] || refuse "tracked files were edited on the server"
}

# Sets target, rollback_to and resumed. Exits if there is nothing to do.
pick_commits() {
  git fetch --quiet origin main 9>&- || refuse "git fetch failed"
  target=$(git rev-parse --verify --quiet "$1^{commit}") || refuse "unknown commit"
  git merge-base --is-ancestor "$target" origin/main || refuse "the commit is not on origin/main"
  git merge-base --is-ancestor HEAD origin/main || refuse "the server commit is not on origin/main"

  if [[ -f $MARKER ]]; then
    # an earlier deploy did not finish, so HEAD cannot be trusted as the good commit
    rollback_to=$(git rev-parse --verify --quiet "$(<"$MARKER")^{commit}") || refuse "$MARKER is unreadable"
    resumed=1
    if [[ $target != $(git rev-parse HEAD) ]] && git merge-base --is-ancestor "$target" HEAD; then
      refuse "${target:0:7} is older than the server, and a deploy is unfinished"
    fi
    step "Resuming an unfinished deploy"
  elif git merge-base --is-ancestor "$target" HEAD; then
    step "Nothing to do: ${target:0:7} is already deployed"
    exit 0
  else
    rollback_to=$(git rev-parse HEAD) || refuse "cannot read HEAD"
  fi
}

always_failing() {
  local try
  for try in 1 2 3; do
    [[ $(health "$1") == failing ]] || return 1
    ((try == 3)) || sleep "$poll_seconds"
  done
}

# Whatever is broken now must not cause a rollback later.
take_baseline() {
  local check state
  for check in "${CHECKS[@]}"; do
    state=$(app_state "${APP[$check]}")
    if [[ ${state% *} != online ]]; then
      skip_app[$check]=1
      skip_health[$check]=1
      step "${APP[$check]} was already failing (${state% *})"
    elif always_failing "$check"; then
      skip_health[$check]=1
      step "${APP[$check]} health was already failing"
    else
      continue
    fi
    already_failing+=" ${APP[$check]}"
  done
}

write_marker() {
  printf '%s\n' "$rollback_to" >"$MARKER.tmp" && mv "$MARKER.tmp" "$MARKER"
}

# --- changing the server -----------------------------------------------------

checkout() { git reset --hard --quiet "$1" 9>&-; }

needs_install() {
  [[ -n $resumed || ! -f $1/node_modules/.package-lock.json ]] ||
    ! git diff --quiet "$rollback_to" "$target" -- "$1/package.json" "$1/package-lock.json"
}

install_package() {
  step "Installing packages in $1"
  # dev dependencies hold the build tools
  (cd "$1" && npm ci --include=dev) 9>&-
}

install_changed() {
  local dir
  for dir in "${PACKAGES[@]}"; do
    needs_install "$dir" || continue
    attempted[$dir]=1
    install_package "$dir" || return 1
  done
}

reinstall_attempted() {
  local dir
  for dir in "${PACKAGES[@]}"; do
    [[ -n ${attempted[$dir]:-} ]] || continue
    install_package "$dir" || return 1
  done
}

# Builds beside the live folder and swaps only on success.
build_frontend() {
  step "Building the frontend"
  rm -rf "$FRONTEND/dist.next" || return 1
  npm --prefix "$FRONTEND" run build -- --outDir dist.next --emptyOutDir 9>&- || return 1
  [[ -d $FRONTEND/dist.next ]] || return 1

  rm -rf "$FRONTEND/dist.previous" || return 1
  had_dist=""
  if [[ -d $FRONTEND/dist ]]; then
    mv "$FRONTEND/dist" "$FRONTEND/dist.previous" || return 1
    had_dist=1
  fi
  if ! mv "$FRONTEND/dist.next" "$FRONTEND/dist"; then
    [[ -z $had_dist ]] || mv "$FRONTEND/dist.previous" "$FRONTEND/dist"
    return 1
  fi
  swapped=1
}

restore_frontend() {
  [[ -n $swapped ]] || return 0
  rm -rf "$FRONTEND/dist" || return 1
  [[ -z $had_dist ]] || mv "$FRONTEND/dist.previous" "$FRONTEND/dist"
}

restart_apps() {
  step "Restarting both apps"
  restarted=1
  local check failed=0
  for check in "${CHECKS[@]}"; do
    pm2 restart "${APP[$check]}" 9>&- || failed=1
  done
  return $failed
}

record_restart_counts() {
  local check state
  for check in "${CHECKS[@]}"; do
    state=$(app_state "${APP[$check]}")
    counts_before_update[$check]=${state##* }
  done
}

# True if PM2 restarted an app since record_restart_counts, so it may run the new code.
restarted_during_update() {
  local check state
  for check in "${CHECKS[@]}"; do
    state=$(app_state "${APP[$check]}")
    ((${state##* } <= counts_before_update[$check])) || return 0
  done
  return 1
}

# --- checking the result -----------------------------------------------------

# Fails if an app left online or restarted by itself. Reads restarts_before.
processes_steady() {
  local check state
  for check in "${CHECKS[@]}"; do
    [[ -z ${skip_app[$check]:-} ]] || continue
    state=$(app_state "${APP[$check]}")
    if [[ ${state% *} != online ]]; then
      step "${APP[$check]} is ${state% *}"
      return 1
    fi
    if ((${state##* } > restarts_before[$check])); then
      step "${APP[$check]} restarted by itself"
      return 1
    fi
  done
}

# Waits for both apps to come up, then watches that they stay up.
check_apps() {
  local check state deadline pending unsettled
  local -A restarts_before=() bad_polls=()
  for check in "${CHECKS[@]}"; do
    state=$(app_state "${APP[$check]}")
    restarts_before[$check]=${state##* }
  done

  step "Waiting for the apps to start"
  deadline=$(deadline_in "$startup_seconds")
  while true; do
    processes_steady || return 1
    pending=""
    for check in "${CHECKS[@]}"; do
      [[ -z ${skip_health[$check]:-} ]] || continue
      [[ $(health "$check") == ok ]] || pending+=" ${APP[$check]}"
    done
    [[ -n $pending ]] || break
    if (($(now_ms) >= deadline)); then
      step "Timed out waiting for:$pending"
      return 1
    fi
    sleep "$poll_seconds"
  done

  step "Watching the apps"
  deadline=$(deadline_in "$watch_seconds")
  while true; do
    sleep "$poll_seconds"
    processes_steady || return 1
    unsettled=""
    for check in "${CHECKS[@]}"; do
      [[ -z ${skip_health[$check]:-} ]] || continue
      if [[ $(health "$check") == ok ]]; then
        bad_polls[$check]=0
        continue
      fi
      bad_polls[$check]=$((${bad_polls[$check]:-0} + 1))
      unsettled=1
      if ((bad_polls[$check] >= 3)); then
        step "${APP[$check]} health is failing"
        return 1
      fi
    done
    # a failure that starts at the end of the window is followed until it settles
    if [[ -z $unsettled ]] && (($(now_ms) >= deadline)); then
      return 0
    fi
  done
}

# --- deploy, roll back, report -----------------------------------------------

deploy() {
  step "Deploying ${target:0:7}"
  record_restart_counts
  checkout "$target" || { reason="git reset failed"; return 1; }
  install_changed || { reason="package install failed"; return 1; }
  build_frontend || { reason="frontend build failed"; return 1; }
  restart_apps || { reason="restart failed"; return 1; }
  check_apps || { reason="apps were unhealthy"; return 1; }
}

roll_back() {
  step "Rolling back to ${rollback_to:0:7}"
  checkout "$rollback_to" || return 1
  if [[ -n $resumed ]]; then
    # The unfinished deploy may have installed, swapped the frontend and
    # restarted already, so dist.previous cannot be trusted: redo all of it.
    local dir
    for dir in "${PACKAGES[@]}"; do attempted[$dir]=1; done
    reinstall_attempted || return 1
    build_frontend || return 1
  else
    reinstall_attempted || return 1
    restore_frontend || return 1
  fi
  if [[ -n $restarted || -n $resumed ]] || restarted_during_update; then
    restart_apps || return 1
    check_apps || return 1
  fi
}

# Best effort: a Discord outage must not change the result.
notify() {
  [[ -n $webhook_url ]] || return 0
  local payload
  payload=$(node "$HELPER" message "$1") &&
    printf 'url = "%s"\n' "$webhook_url" |
    curl --config - -sf --max-time 10 -H 'Content-Type: application/json' \
      --data-binary "$payload" >/dev/null 2>&1 ||
    step "Discord notification failed"
}

finish() {
  local code=$1 message=$2
  # the marker stays after a failed rollback so the next deploy knows the good commit
  ((code == 30)) || rm -f "$MARKER"
  step "$message"
  notify "$message"
  exit "$code"
}

main() {
  exec 2>&1
  [[ -n ${APP_ROOT:-} && -n ${DEPLOY_STATUS_FILE:-} ]] || {
    echo "APP_ROOT and DEPLOY_STATUS_FILE must be set"
    exit 10
  }
  [[ $DEPLOY_STATUS_FILE == /* ]] || DEPLOY_STATUS_FILE="$PWD/$DEPLOY_STATUS_FILE"
  cd "$APP_ROOT" || refuse "cannot open APP_ROOT"
  APP_ROOT=$PWD

  if [[ -f scripts/deploy-config.sh ]]; then
    set +u
    # shellcheck source=/dev/null
    . scripts/deploy-config.sh
    set -u
  fi
  export PATH="$PATH:${HOME:-}/.bun/bin"
  startup_seconds=${DEPLOY_STARTUP_TIMEOUT:-300}
  watch_seconds=${DEPLOY_WATCH_SECONDS:-180}
  poll_seconds=${DEPLOY_POLL_SECONDS:-10}

  acquire_lock
  check_server
  webhook_url=$(read_env ADMIN_LOG_WEBHOOK)
  control_secret=$(read_env BOT_CONTROL_SECRET)
  # without it the bot check would look already failing and be skipped
  [[ -n $control_secret ]] || refuse "BOT_CONTROL_SECRET is not set in .env"
  pick_commits "${1:-}"
  # after an unfinished deploy the apps may already be broken by it, so every check counts
  [[ -n $resumed ]] || take_baseline
  write_marker || refuse "cannot write $MARKER"

  local note=""
  [[ -z $already_failing ]] || note=" (already failing before:$already_failing)"
  if deploy; then
    finish 0 "Deployed ${target:0:7}$note"
  fi
  step "Deploy failed: $reason"
  if roll_back; then
    finish 20 "Rolled back to ${rollback_to:0:7}: deploy of ${target:0:7} failed, $reason$note"
  fi
  finish 30 "ROLLBACK FAILED: deploy of ${target:0:7} failed, $reason, and returning to ${rollback_to:0:7} did not work. Check the server."
}

# read in full before running, so an updated checkout cannot change it mid-run
main "$@"
exit
