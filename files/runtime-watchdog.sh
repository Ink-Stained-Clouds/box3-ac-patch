#!/usr/bin/env bash
# Game-runtime watchdog for BOX local engine (run from cron every 10 minutes).
#
# 1. Kills orphaned game servers: a `launch.js --useProdBundle` process whose
#    parent is not a live `launcher.js`. The engine's idle reaper only knows
#    runtimes its current launcher started, so these would spin forever.
# 2. Warns (never kills) about runtimes that have lived longer than
#    WARN_AGE_SEC while using more than WARN_CPU percent: these are what
#    starved createSession and froze joins at 99% before.
#
#   runtime-watchdog.sh            # act
#   runtime-watchdog.sh --dry-run  # report only
set -u

LOG=${WATCHDOG_LOG:-/var/log/box3-runtime-watchdog.log}
WARN_AGE_SEC=${WARN_AGE_SEC:-21600}   # 6h
WARN_CPU=${WARN_CPU:-40}              # % of one core, sampled over 5s
DRY=0
[ "${1:-}" = "--dry-run" ] && DRY=1

log() {
  local line
  line="$(date -u +%FT%TZ) $*"
  echo "$line"
  echo "$line" >>"$LOG"
  logger -t box3-watchdog -- "$*" 2>/dev/null || true
}

cmd_of() { tr '\0' ' ' <"/proc/$1/cmdline" 2>/dev/null; }
ppid_of() { awk '{print $4}' "/proc/$1/stat" 2>/dev/null; }
# utime+stime in clock ticks
ticks_of() { awk '{print $14+$15}' "/proc/$1/stat" 2>/dev/null; }

descendants() {
  local p c
  for c in $(pgrep -P "$1"); do
    echo "$c"
    descendants "$c"
  done
}

kill_tree() {
  local pid=$1 all
  all="$(descendants "$pid") $pid"
  kill -TERM $all 2>/dev/null
  sleep 5
  for p in $all; do
    [ -d "/proc/$p" ] && kill -KILL "$p" 2>/dev/null
  done
}

# Only real node processes: pgrep -f also matches shells/ssh whose command
# line merely contains the pattern (including this script's caller).
RUNTIMES=()
for pid in $(pgrep -f 'launch\.js --useProdBundle'); do
  [ "$(cat "/proc/$pid/comm" 2>/dev/null)" = "node" ] && RUNTIMES+=("$pid")
done
[ ${#RUNTIMES[@]} -eq 0 ] && exit 0

HZ=$(getconf CLK_TCK)
declare -A T0
for pid in "${RUNTIMES[@]}"; do T0[$pid]=$(ticks_of "$pid"); done
sleep 5

for pid in "${RUNTIMES[@]}"; do
  [ -d "/proc/$pid" ] || continue
  parent=$(ppid_of "$pid")
  pcmd=$(cmd_of "$parent")
  age=$(ps -o etimes= -p "$pid" | tr -d ' ')
  t1=$(ticks_of "$pid")
  cpu=$(( ( ${t1:-0} - ${T0[$pid]:-0} ) * 100 / HZ / 5 ))
  wd=$(readlink "/proc/$pid/cwd" 2>/dev/null)
  desc="pid=$pid ppid=$parent age=${age}s cpu=${cpu}% cwd=$wd"

  if [[ "$pcmd" != *launcher.js* ]]; then
    if [ $DRY -eq 1 ]; then
      log "DRY orphan runtime would be killed: $desc parent='${pcmd:0:80}'"
    else
      log "killing orphan runtime: $desc parent='${pcmd:0:80}'"
      kill_tree "$pid"
    fi
    continue
  fi

  if [ "${age:-0}" -ge "$WARN_AGE_SEC" ] && [ "$cpu" -ge "$WARN_CPU" ]; then
    log "WARN long-lived busy runtime (idle reaper never freed it): $desc"
  fi
done
