"""Standalone checks for db.py (run with: python3 test_db.py). No pytest in this project."""
import os
import tempfile

import pandas as pd

from db import init_db, record_exams, fetch_all

db_path = os.path.join(tempfile.mkdtemp(prefix="db_test_"), "analisis.db")

exams_df = pd.DataFrame([
    {
        "studyuid": "1.2.3",
        "patientid": "anon-uuid-aaa",
        "study_date": "20240115",
        "hospital": "Hospital A",
        "full_exam": 1,
        "Year 1": 0.01, "Year 2": 0.02, "Year 3": 0.03, "Year 4": 0.04, "Year 5": 0.05,
        "mirai_error": None,
    },
    {
        "studyuid": "4.5.6",
        "patientid": "anon-uuid-bbb",
        "study_date": "20230310",
        "hospital": "Hospital B",
        "full_exam": 0,
        "Year 1": None, "Year 2": None, "Year 3": None, "Year 4": None, "Year 5": None,
        "mirai_error": None,
    },
])

init_db(db_path)
record_exams(exams_df, db_path)

rows = fetch_all(db_path)
assert len(rows) == 2, f"esperaba 2 filas, hay {len(rows)}"

by_uid = {r["study_uid"]: r for r in rows}
assert by_uid["1.2.3"]["anonymization_id"] == "anon-uuid-aaa"
assert by_uid["1.2.3"]["hospital"] == "Hospital A"
assert by_uid["1.2.3"]["study_year"] == "2024"
assert by_uid["1.2.3"]["score_year_1"] == 0.01
assert by_uid["1.2.3"]["score_year_5"] == 0.05
assert by_uid["4.5.6"]["study_year"] == "2023"
assert by_uid["4.5.6"]["score_year_1"] is None

# re-registrar el mismo estudio (ej. se reanaliza) actualiza, no duplica
updated_df = exams_df.copy()
updated_df.loc[updated_df["studyuid"] == "1.2.3", "Year 1"] = 0.99
record_exams(updated_df, db_path)
rows = fetch_all(db_path)
assert len(rows) == 2, f"se duplico en vez de actualizar: {len(rows)} filas"
by_uid = {r["study_uid"]: r for r in rows}
assert by_uid["1.2.3"]["score_year_1"] == 0.99

# --- zip_name + estado -------------------------------------------------------------------------------
# estado: 'error' when MIRAI failed, 'incompleto' when the exam is not full, 'analizado' otherwise.
zdb = os.path.join(tempfile.mkdtemp(prefix="db_test_zip_"), "analisis.db")
zdf = pd.DataFrame([
    {"studyuid": "u-ok", "patientid": "p1", "study_date": "20260316", "hospital": "H", "full_exam": 1,
     "Year 1": 0.1, "Year 2": 0.2, "Year 3": 0.3, "Year 4": 0.4, "Year 5": 0.5, "mirai_error": None},
    {"studyuid": "u-err", "patientid": "p2", "study_date": "20260316", "hospital": "H", "full_exam": 1,
     "Year 1": None, "Year 2": None, "Year 3": None, "Year 4": None, "Year 5": None, "mirai_error": "boom"},
    {"studyuid": "u-inc", "patientid": "p3", "study_date": "20260316", "hospital": "H", "full_exam": 0,
     "Year 1": None, "Year 2": None, "Year 3": None, "Year 4": None, "Year 5": None, "mirai_error": None},
])
record_exams(zdf, zdb, zip_name="20260316_72541836.zip")
zrows = {r["study_uid"]: r for r in fetch_all(zdb)}
assert zrows["u-ok"]["zip_name"] == "20260316_72541836.zip"
assert zrows["u-ok"]["estado"] == "analizado"
assert zrows["u-err"]["estado"] == "error"
assert zrows["u-inc"]["estado"] == "incompleto"

# Re-recording without a zip name (Streamlit, older callers) must not erase the stored one.
record_exams(zdf.iloc[:1], zdb)
assert {r["study_uid"]: r for r in fetch_all(zdb)}["u-ok"]["zip_name"] == "20260316_72541836.zip"

# Without any zip name the column stays NULL.
ndb = os.path.join(tempfile.mkdtemp(prefix="db_test_nozip_"), "analisis.db")
record_exams(zdf.iloc[:1], ndb)
assert fetch_all(ndb)[0]["zip_name"] is None

# A zip name that could carry a patient name is never stored; only <YYYYMMDD>_<8 digits>.zip is.
record_exams(zdf.iloc[:1], ndb, zip_name="TELLO_PACHERRES_HANNY_20261202.zip")
assert fetch_all(ndb)[0]["zip_name"] is None, "patient-name zip must not be stored"
record_exams(zdf.iloc[:1], zdb, zip_name="TELLO_PACHERRES_HANNY_20261202.zip")
assert {r["study_uid"]: r for r in fetch_all(zdb)}["u-ok"]["zip_name"] == "20260316_72541836.zip", "unsafe name must not overwrite"

# --- migration: a database created before these columns keeps its rows and gains the columns ----------
import sqlite3
odb = os.path.join(tempfile.mkdtemp(prefix="db_test_old_"), "analisis.db")
c = sqlite3.connect(odb)
c.execute("""CREATE TABLE estudios_analizados (study_uid TEXT PRIMARY KEY, anonymization_id TEXT, hospital TEXT,
    study_year TEXT, study_date TEXT, score_year_1 REAL, score_year_2 REAL, score_year_3 REAL, score_year_4 REAL,
    score_year_5 REAL, mirai_error TEXT, analyzed_at TEXT NOT NULL)""")
c.execute("INSERT INTO estudios_analizados (study_uid, score_year_1, mirai_error, analyzed_at) VALUES ('old1', 0.7, NULL, 'x')")
c.execute("INSERT INTO estudios_analizados (study_uid, mirai_error, analyzed_at) VALUES ('old2', 'fail', 'x')")
c.commit(); c.close()
init_db(odb)
init_db(odb)  # idempotent: running it twice must not fail
orows = {r["study_uid"]: r for r in fetch_all(odb)}
assert len(orows) == 2 and orows["old1"]["score_year_1"] == 0.7, "migration must keep existing rows"
assert orows["old1"]["estado"] == "analizado" and orows["old2"]["estado"] == "error", "old rows get a derived estado"
assert orows["old1"]["zip_name"] is None

# --- hardening found by independent verification ---------------------------------------------------------
# The whitelist must be strict: no trailing newline, no non-ASCII digits.
hdb = os.path.join(tempfile.mkdtemp(prefix="db_test_strict_"), "analisis.db")
for bad in ("20260316_72541836.zip\n", "\uff12\uff10\uff12\uff16\uff10\uff13\uff11\uff16_72541836.zip", "../20260316_72541836.zip"):
    record_exams(zdf.iloc[:1], hdb, zip_name=bad)
    assert fetch_all(hdb)[0]["zip_name"] is None, f"unsafe zip name stored: {bad!r}"

# Concurrent init_db on an old-schema database must never fail (check-then-ALTER race).
import subprocess, sys
cdb = os.path.join(tempfile.mkdtemp(prefix="db_test_race_"), "analisis.db")
c = sqlite3.connect(cdb)
c.execute("""CREATE TABLE estudios_analizados (study_uid TEXT PRIMARY KEY, anonymization_id TEXT, hospital TEXT,
    study_year TEXT, study_date TEXT, score_year_1 REAL, score_year_2 REAL, score_year_3 REAL, score_year_4 REAL,
    score_year_5 REAL, mirai_error TEXT, analyzed_at TEXT NOT NULL)""")
c.commit(); c.close()
code = "import sys; sys.path.insert(0, %r); import db; db.init_db(%r)" % (os.path.dirname(os.path.abspath(__file__)), cdb)
procs = [subprocess.Popen([sys.executable, "-c", code], stderr=subprocess.PIPE) for _ in range(8)]
for p in procs:
    err = p.communicate()[1].decode()
    assert p.returncode == 0, f"concurrent init_db failed: {err[-200:]}"

print("OK: todos los checks de db.py pasaron")
