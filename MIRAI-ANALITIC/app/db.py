"""Local SQLite registry of analyzed exams: anonymization id, hospital, year and MIRAI scores."""
import datetime as dt
import os
import re
import sqlite3
from pathlib import Path

DB_PATH = os.environ.get("DB_PATH", "/data/analisis.db")

SCORE_COLUMNS = ["score_year_1", "score_year_2", "score_year_3", "score_year_4", "score_year_5"]

SCHEMA = """
CREATE TABLE IF NOT EXISTS estudios_analizados (
    study_uid TEXT PRIMARY KEY,
    anonymization_id TEXT,
    hospital TEXT,
    study_year TEXT,
    study_date TEXT,
    score_year_1 REAL,
    score_year_2 REAL,
    score_year_3 REAL,
    score_year_4 REAL,
    score_year_5 REAL,
    mirai_error TEXT,
    analyzed_at TEXT NOT NULL,
    zip_name TEXT,
    estado TEXT
)
"""

# Columns added after the first release. init_db adds them to databases created before.
_ADDED_COLUMNS = {"zip_name": "TEXT", "estado": "TEXT"}

# Only <YYYYMMDD>_<8 digits>.zip is stored: it lets the study be found again in MedDream without keeping
# anything that could carry a patient name (manual downloads are named after the patient).
_SAFE_ZIP_NAME = re.compile(r"\d{8}_\d{8}\.zip", re.ASCII)


def init_db(db_path: str = DB_PATH) -> None:
    Path(db_path).parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(db_path)
    try:
        conn.execute(SCHEMA)
        existing = {r[1] for r in conn.execute("PRAGMA table_info(estudios_analizados)")}
        for column, ctype in _ADDED_COLUMNS.items():
            if column not in existing:
                try:
                    conn.execute(f"ALTER TABLE estudios_analizados ADD COLUMN {column} {ctype}")
                except sqlite3.OperationalError as e:  # another process added it between the check and the ALTER
                    if "duplicate column name" not in str(e):
                        raise
        # Rows from before the column existed: derive estado from what is stored (no score = incomplete).
        conn.execute(
            """UPDATE estudios_analizados SET estado = CASE
                   WHEN mirai_error IS NOT NULL THEN 'error'
                   WHEN score_year_1 IS NULL THEN 'incompleto'
                   ELSE 'analizado' END
               WHERE estado IS NULL"""
        )
        conn.commit()
    finally:
        conn.close()


def _estado(row) -> str:
    err = row.get("mirai_error")
    if err is not None and err == err:  # NaN != NaN
        return "error"
    full = row.get("full_exam")
    if full is not None and full == full and int(full) == 0:
        return "incompleto"
    return "analizado"


def record_exams(exams_df, db_path: str = DB_PATH, zip_name: str | None = None) -> None:
    """Upsert one row per exam (by study_uid): re-analyzing the same study updates it, never duplicates.

    zip_name is stored only when it matches <YYYYMMDD>_<8 digits>.zip; otherwise it is ignored, and a
    previously stored name is never erased by a later call without one."""
    init_db(db_path)
    safe_zip = zip_name if zip_name and _SAFE_ZIP_NAME.fullmatch(zip_name) else None
    now = dt.datetime.now().isoformat(timespec="seconds")
    conn = sqlite3.connect(db_path)
    try:
        for _, row in exams_df.iterrows():
            study_date = row.get("study_date")
            study_year = str(study_date)[:4] if study_date else None
            conn.execute(
                """INSERT INTO estudios_analizados
                   (study_uid, anonymization_id, hospital, study_year, study_date,
                    score_year_1, score_year_2, score_year_3, score_year_4, score_year_5,
                    mirai_error, analyzed_at, zip_name, estado)
                   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)
                   ON CONFLICT(study_uid) DO UPDATE SET
                     anonymization_id=excluded.anonymization_id,
                     hospital=excluded.hospital,
                     study_year=excluded.study_year,
                     study_date=excluded.study_date,
                     score_year_1=excluded.score_year_1,
                     score_year_2=excluded.score_year_2,
                     score_year_3=excluded.score_year_3,
                     score_year_4=excluded.score_year_4,
                     score_year_5=excluded.score_year_5,
                     mirai_error=excluded.mirai_error,
                     analyzed_at=excluded.analyzed_at,
                     zip_name=COALESCE(excluded.zip_name, estudios_analizados.zip_name),
                     estado=excluded.estado
                """,
                (
                    row.get("studyuid"),
                    row.get("patientid"),
                    row.get("hospital"),
                    study_year,
                    study_date,
                    row.get("Year 1"),
                    row.get("Year 2"),
                    row.get("Year 3"),
                    row.get("Year 4"),
                    row.get("Year 5"),
                    row.get("mirai_error"),
                    now,
                    safe_zip,
                    _estado(row),
                ),
            )
        conn.commit()
    finally:
        conn.close()


def fetch_all(db_path: str = DB_PATH) -> list[dict]:
    init_db(db_path)
    conn = sqlite3.connect(db_path)
    conn.row_factory = sqlite3.Row
    try:
        return [dict(r) for r in conn.execute("SELECT * FROM estudios_analizados ORDER BY analyzed_at DESC")]
    finally:
        conn.close()
