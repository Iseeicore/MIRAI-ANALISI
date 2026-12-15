#!/usr/bin/env bash
# Runs monthly_ingest.js one month at a time (MedDream /search returns at most 1000 studies per query).
# Usage: run_months.sh <first_month> <last_month> [year]    e.g. run_months.sh 3 12 2026
# Two passes per month: the second retries studies that failed in the first. Resumable via each month's ledger.
set -u
first=${1:-3}; last=${2:-12}; year=${3:-2026}
here=$(cd "$(dirname "$0")" && pwd)
for m in $(seq "$first" "$last"); do
  mm=$(printf '%02d' "$m")
  from="$year-$mm-01"
  to=$(date -d "$from +1 month -1 day" +%F)
  for pass in 1 2; do
    for attempt in 1 2 3 4 5; do
      echo "[$(date +%T)] month $mm pass $pass attempt $attempt ($from..$to)"
      if SCRAPE_FROM=$from SCRAPE_TO=$to node "$here/monthly_ingest.js"; then break; fi
      echo "[$(date +%T)] run failed (browser/portal); retrying in 60 s"; sleep 60
    done
  done
done
echo "[$(date +%T)] all months done"
