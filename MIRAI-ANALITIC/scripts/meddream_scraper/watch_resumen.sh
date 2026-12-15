#!/usr/bin/env bash
# Exports the monthly summary when a month finishes: month N is done when month N+1's output folder exists
# (run_months.sh starts the next month only after both passes of N), and December when the runner stops.
# Usage: watch_resumen.sh <first_month> <last_month> [year]     Runs until every month has been exported.
set -u
first=${1:-3}; last=${2:-12}; year=${3:-2026}
here=$(cd "$(dirname "$0")" && pwd)
declare -A done_m
while :; do
  pending=0
  for m in $(seq "$first" "$last"); do
    mm=$(printf '%02d' "$m"); key="$year-$mm"
    [ -n "${done_m[$key]:-}" ] && continue
    pending=1
    nxt=$(printf '%02d' $((m+1)))
    if ls -d "$here"/output/"$year-$nxt"-01_* >/dev/null 2>&1 \
       || { [ "$m" -eq "$last" ] && ! systemctl --user is-active --quiet mirai-ingest-months; }; then
      echo "[$(date +%T)] month $key finished -> exporting summary"
      if "$here/export_resumen.sh" "$key"; then done_m[$key]=1; else echo "export failed for $key, will retry"; fi
    fi
  done
  [ "$pending" -eq 0 ] && { echo "[$(date +%T)] all summaries exported"; exit 0; }
  sleep 120
done
