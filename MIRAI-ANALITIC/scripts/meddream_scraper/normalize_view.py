"""Client-side fix: fill ViewPosition on exported DICOMs so the deployed /ingest can classify the views.

Usage (inside the project's Python image): python normalize_view.py <input_zip> <output_zip>
Some scanners (e.g. Fujifilm) only carry the view in ViewCodeSequence / AcquisitionDeviceProcessingDescription.
"""
import sys
import tempfile
import zipfile
from pathlib import Path

import pydicom

CODE_TO_VIEW = {"R-10242": "CC", "R-10226": "MLO", "R-10228": "ML"}


def view_from_dataset(ds):
    if ds.get("ViewPosition"):
        return None
    for item in ds.get("ViewCodeSequence") or []:
        value = CODE_TO_VIEW.get(str(item.get("CodeValue", "")))
        if value:
            return value
        meaning = str(item.get("CodeMeaning", "")).lower()
        if "cranio" in meaning:
            return "CC"
        if "oblique" in meaning or "medio" in meaning:
            return "MLO"
    desc = str(ds.get("AcquisitionDeviceProcessingDescription", "")).upper()
    tail = desc.split(",")[-1].strip()
    return tail if tail in ("CC", "MLO", "ML") else None


def main(src, dst):
    stats = {"files": 0, "patched": 0, "unresolved": 0}
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        with zipfile.ZipFile(src) as zf:
            zf.extractall(root)
        for path in sorted(p for p in root.rglob("*") if p.is_file()):
            try:
                ds = pydicom.dcmread(path)
            except Exception:
                continue
            stats["files"] += 1
            view = view_from_dataset(ds)
            if view:
                ds.ViewPosition = view
                ds.save_as(path)
                stats["patched"] += 1
            elif not ds.get("ViewPosition"):
                stats["unresolved"] += 1
        with zipfile.ZipFile(dst, "w", zipfile.ZIP_STORED) as out:
            for path in sorted(p for p in root.rglob("*") if p.is_file()):
                out.write(path, path.relative_to(root).as_posix())
    print(stats)


if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
