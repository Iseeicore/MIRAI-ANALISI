"""Monthly summary: CSV + formatted Excel from the analysis DB snapshot and the scraper ledger.

Usage (run inside the analyzer image, see export_resumen.sh):
    python export_resumen.py --db snap.db --ledger ledger.csv --month 2026-03 --out /out

Only anonymized data leaves the DB (anonymization_id, scores, zip_name). The ledger contributes traceability
(zip name, status, reason) and deliberately drops patient id, accession and StudyInstanceUID.
"""
import argparse
import csv
import re
import sqlite3
from pathlib import Path

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

ESTADO_LEDGER = {"ingested": "analizado", "check": "incompleto", "error": "error", "duplicate": "duplicado"}
HEADER_FILL = PatternFill("solid", fgColor="C2185B")
COLORS = {"analizado": "E8F5E9", "incompleto": "FFF8E1", "error": "FFEBEE", "duplicado": "ECEFF1"}


def safe(v):
    """Neutralize spreadsheet formula injection in text cells."""
    if isinstance(v, str) and v[:1] in ("=", "+", "-", "@", "\t", "\r"):
        return "'" + v
    return v


def reason(status, note):
    note = note or ""
    if status == "ingested":
        return ""
    if status == "check":
        return "Examen incompleto: faltan vistas para puntuar"
    if status == "duplicate":
        return "Estudio repetido en la lista de MedDream"
    if "ISO image has failed" in note or "Export has failed" in note or "Archive task" in note:
        return "MedDream no pudo generar el ZIP (fallo de ISO)"
    if "Timeout" in note:
        return "Tiempo de espera agotado en MedDream"
    if "curl" in note.lower():
        return "Fallo al enviar el ZIP al analizador"
    return re.sub(r"\s+", " ", note)[:120]


def read_ledger(path):
    rows = []
    with open(path, encoding="utf-8-sig", newline="") as f:
        for r in csv.DictReader(f):
            rows.append({
                "fecha": r.get("date", ""), "zip": r.get("zip_name", ""),
                "estado": ESTADO_LEDGER.get(r.get("status", ""), r.get("status", "")),
                "motivo": reason(r.get("status", ""), r.get("note", "")),
                "tot": r.get("total_exams", ""), "full": r.get("full_exams", ""), "inc": r.get("incomplete_exams", ""),
                "procesado": r.get("processed_at", ""),
            })
    rows.sort(key=lambda x: (x["fecha"], x["zip"]))
    return rows


def style_sheet(ws, widths, estado_col=None, score_cols=()):
    for c in ws[1]:
        c.font = Font(bold=True, color="FFFFFF")
        c.fill = HEADER_FILL
        c.alignment = Alignment(horizontal="center", vertical="center", wrap_text=True)
    ws.row_dimensions[1].height = 30
    ws.freeze_panes = "A2"
    ws.auto_filter.ref = ws.dimensions
    for i, w in enumerate(widths, 1):
        ws.column_dimensions[get_column_letter(i)].width = w
    for row in ws.iter_rows(min_row=2):
        for idx in score_cols:
            row[idx].number_format = "0.0000"
        if estado_col is not None:
            fill = COLORS.get(str(row[estado_col].value))
            if fill:
                row[estado_col].fill = PatternFill("solid", fgColor=fill)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", required=True)
    ap.add_argument("--ledger", required=True)
    ap.add_argument("--month", required=True)  # YYYY-MM
    ap.add_argument("--out", required=True)
    a = ap.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    prefix = a.month.replace("-", "")

    conn = sqlite3.connect(f"file:{a.db}?mode=ro", uri=True)
    db_rows = conn.execute(
        """SELECT study_date, zip_name, estado, anonymization_id, hospital,
                  score_year_1, score_year_2, score_year_3, score_year_4, score_year_5, mirai_error, analyzed_at
           FROM estudios_analizados WHERE study_date LIKE ? ORDER BY study_date, zip_name""", (prefix + "%",)).fetchall()
    conn.close()
    led = read_ledger(a.ledger)

    h_an = ["Fecha del estudio", "Nombre del ZIP", "Estado", "ID anonimizado", "Hospital",
            "Score 1 año", "Score 2 años", "Score 3 años", "Score 4 años", "Score 5 años", "Error MIRAI", "Analizado el"]
    h_tr = ["Fecha del estudio", "Nombre del ZIP", "Estado", "Motivo", "Exámenes", "Completos", "Incompletos", "Procesado el (UTC)"]

    def fmt_date(d):
        d = str(d or "")
        return f"{d[:4]}-{d[4:6]}-{d[6:8]}" if re.fullmatch(r"\d{8}", d) else d

    an_rows = [[fmt_date(r[0]), r[1], r[2], r[3], r[4], *r[5:10], r[10], r[11]] for r in db_rows]
    tr_rows = [[x["fecha"], x["zip"], x["estado"], x["motivo"], x["tot"], x["full"], x["inc"], x["procesado"]] for x in led]

    # CSV (UTF-8 with BOM so Excel opens accents correctly)
    for name, header, rows in ((f"analizados_{a.month}.csv", h_an, an_rows), (f"trazabilidad_{a.month}.csv", h_tr, tr_rows)):
        with open(out / name, "w", encoding="utf-8-sig", newline="") as f:
            w = csv.writer(f)
            w.writerow(header)
            w.writerows([[safe(c) for c in r] for r in rows])

    # Excel
    wb = Workbook()
    ws = wb.active
    ws.title = "Resumen"
    counts = {}
    for x in led:
        counts[x["estado"]] = counts.get(x["estado"], 0) + 1
    db_counts = {}
    for r in db_rows:
        db_counts[r[2]] = db_counts.get(r[2], 0) + 1
    ws.append(["Concepto", "Cantidad"])
    ws.append([f"Estudios procesados por el scraper ({a.month})", len(led)])
    for k in ("analizado", "incompleto", "error", "duplicado"):
        ws.append([f"  Scraper: {k}", counts.get(k, 0)])
    ws.append(["Estudios registrados en la base del mes", len(db_rows)])
    for k in ("analizado", "incompleto", "error"):
        ws.append([f"  Base: {k}", db_counts.get(k, 0)])
    style_sheet(ws, [58, 14])
    ws.auto_filter.ref = None

    wa = wb.create_sheet("Analizados")
    wa.append(h_an)
    for r in an_rows:
        wa.append([safe(c) for c in r])
    style_sheet(wa, [16, 24, 13, 38, 16, 12, 12, 12, 12, 12, 30, 20], estado_col=2, score_cols=range(5, 10))

    wt = wb.create_sheet("Trazabilidad")
    wt.append(h_tr)
    for r in tr_rows:
        wt.append([safe(c) for c in r])
    style_sheet(wt, [16, 24, 13, 52, 11, 11, 12, 26], estado_col=2)

    wb.save(out / f"resumen_{a.month}.xlsx")
    print(f"{a.month}: ledger={len(led)} {counts} | db={len(db_rows)} {db_counts}")


main()
