#!/usr/bin/env bash
# Writes CSV + formatted Excel for one month into $RESUMEN_DIR (default ~/Documentos/RESUMEN_MIRAI/<YYYY-MM>).
# Usage: export_resumen.sh 2026-03        (safe to run while the ingest is running: it snapshots the DB first)
set -euo pipefail
month=${1:?usage: export_resumen.sh YYYY-MM}
here=$(cd "$(dirname "$0")" && pwd)
root=${RESUMEN_DIR:-$HOME/Documentos/RESUMEN_MIRAI}
out="$root/$month"
ledger=$(ls -d "$here"/output/"$month"-01_*/ledger.csv 2>/dev/null | head -1 || true)
[ -n "$ledger" ] || { echo "no ledger for $month yet"; exit 0; }
tmp=$(mktemp -d); trap 'rm -rf "$tmp"' EXIT
mkdir -p "$out"
# Consistent snapshot of the live SQLite (online backup API), then copy it out of the container.
docker exec dicom-analyzer-api python -c "
import sqlite3
s=sqlite3.connect('file:/data/analisis.db?mode=ro',uri=True); d=sqlite3.connect('/tmp/snap.db'); s.backup(d); d.close(); s.close()"
docker cp dicom-analyzer-api:/tmp/snap.db "$tmp/snap.db"
docker exec dicom-analyzer-api rm -f /tmp/snap.db
cp "$ledger" "$tmp/ledger.csv"
IMG=$(docker inspect dicom-analyzer-api --format '{{.Config.Image}}')
docker run --rm --network none --user "$(id -u):$(id -g)" \
  -v "$tmp":/in:ro -v "$out":/out -v "$here/export_resumen.py":/export_resumen.py:ro \
  --entrypoint python "$IMG" -I /export_resumen.py --db /in/snap.db --ledger /in/ledger.csv --month "$month" --out /out
