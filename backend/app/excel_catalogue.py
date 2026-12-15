"""Extract models and embedded row-anchored photographs from .xlsx catalogue workbooks."""
from __future__ import annotations

import hashlib
import io
import posixpath
import re
import xml.etree.ElementTree as ET
import zipfile
from dataclasses import dataclass, field
from typing import Any

from openpyxl import load_workbook

NS = {
    "main": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "rel": "http://schemas.openxmlformats.org/package/2006/relationships",
    "xdr": "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
}

CATALOGUE_ALIASES = {
    "model_no": {"model", "modelno", "modelnumber", "designno", "designnumber", "itemno", "code", "sku", "article"},
    "name": {"designname", "design", "product", "productname", "item", "name", "title", "particulars"},
    "category": {"category", "designcategory", "type", "collection", "range"},
    "maker": {"maker", "artisan", "worker", "karigar", "preparedby"},
    "material": {"material", "materials", "rawmaterial", "fabric"},
    "cost": {"cost", "price", "rate", "amount", "mrp"},
    "description": {"description", "desc", "notes", "remarks", "details"},
}


def _norm_ascii(value: Any) -> str:
    return re.sub(r"[^a-z0-9]", "", str(value or "").lower())


def _clean_model_no(value: Any) -> str:
    if value is None:
        return ""
    if isinstance(value, float) and value.is_integer():
        return str(int(value))
    return str(value).strip()


def _resolve_rel_target(base_dir: str, target: str) -> str:
    target = target.lstrip("/")
    if target.startswith("xl/"):
        return posixpath.normpath(target)
    return posixpath.normpath(posixpath.join(base_dir, target))


def _rels_map(zf: zipfile.ZipFile, rels_path: str) -> dict[str, tuple[str, str]]:
    """Return {rId: (type_suffix, resolved_zip_path)} for a .rels entry."""
    if rels_path not in zf.namelist():
        return {}
    root = ET.fromstring(zf.read(rels_path))
    # rels_path is e.g. xl/worksheets/_rels/sheet1.xml.rels -> parent part dir is xl/worksheets
    parts = rels_path.split("/")
    base_dir = "/".join(parts[:-2]) if len(parts) >= 2 and parts[-2] == "_rels" else posixpath.dirname(rels_path)
    out: dict[str, tuple[str, str]] = {}
    for rel in root.findall("rel:Relationship", NS):
        rid = rel.attrib.get("Id", "")
        rtype = rel.attrib.get("Type", "").rsplit("/", 1)[-1]
        target = rel.attrib.get("Target", "")
        if rid and target:
            out[rid] = (rtype, _resolve_rel_target(base_dir, target))
    return out


def _sheet_zip_paths(zf: zipfile.ZipFile) -> dict[str, str]:
    """Map worksheet title -> zip path (e.g. 'Sheet1' -> 'xl/worksheets/sheet1.xml')."""
    if "xl/workbook.xml" not in zf.namelist():
        return {}
    wb_root = ET.fromstring(zf.read("xl/workbook.xml"))
    wb_rels = _rels_map(zf, "xl/_rels/workbook.xml.rels")
    out: dict[str, str] = {}
    for sheet in wb_root.findall(".//main:sheet", NS):
        name = sheet.attrib.get("name", "")
        rid = sheet.attrib.get(f"{{{NS['r']}}}id", "")
        if name and rid in wb_rels:
            rtype, target = wb_rels[rid]
            if rtype == "worksheet":
                out[name] = target
    return out


def _extract_sheet_images_by_row(zf: zipfile.ZipFile, sheet_zip_path: str) -> dict[int, list[tuple[int, bytes]]]:
    """Return {excel_1based_row: [(col0, image_bytes), ...]} for all picture anchors in a worksheet."""
    sheet_dir = posixpath.dirname(sheet_zip_path)
    sheet_file = posixpath.basename(sheet_zip_path)
    sheet_rels_path = posixpath.join(sheet_dir, "_rels", f"{sheet_file}.rels")
    sheet_rels = _rels_map(zf, sheet_rels_path)

    drawing_paths = [path for rtype, path in sheet_rels.values() if rtype == "drawing" and path in zf.namelist()]
    if not drawing_paths:
        return {}

    by_row: dict[int, list[tuple[int, bytes]]] = {}
    names = set(zf.namelist())
    for drawing_path in drawing_paths:
        drawing_dir = posixpath.dirname(drawing_path)
        drawing_file = posixpath.basename(drawing_path)
        drawing_rels = _rels_map(zf, posixpath.join(drawing_dir, "_rels", f"{drawing_file}.rels"))
        root = ET.fromstring(zf.read(drawing_path))
        for tag in ("twoCellAnchor", "oneCellAnchor"):
            for anchor in root.findall(f"xdr:{tag}", NS):
                pic = anchor.find("xdr:pic", NS)
                if pic is None:
                    continue
                from_el = anchor.find("xdr:from", NS)
                blip = pic.find(".//a:blip", NS)
                if from_el is None or blip is None:
                    continue
                row_el = from_el.find("xdr:row", NS)
                col_el = from_el.find("xdr:col", NS)
                rid = blip.attrib.get(f"{{{NS['r']}}}embed", "")
                if row_el is None or rid not in drawing_rels:
                    continue
                _, media_path = drawing_rels[rid]
                if media_path not in names:
                    continue
                row_1based = int(row_el.text or "0") + 1
                col_0based = int(col_el.text or "0") if col_el is not None else 0
                by_row.setdefault(row_1based, []).append((col_0based, zf.read(media_path)))

    for row_idx in by_row:
        by_row[row_idx].sort(key=lambda item: item[0])
    return by_row


def _detect_header_and_mapping(ws) -> tuple[int, dict[str, int]]:
    """Find the header row (1-based) and column indices (0-based) for known catalogue fields."""
    best_row = 0
    best_map: dict[str, int] = {}
    for row_idx, row in enumerate(ws.iter_rows(min_row=1, max_row=25, values_only=True), start=1):
        if not row:
            continue
        col_map: dict[str, int] = {}
        for col_idx, cell in enumerate(row):
            norm = _norm_ascii(cell)
            if not norm:
                continue
            for field_name, aliases in CATALOGUE_ALIASES.items():
                if norm in aliases and field_name not in col_map:
                    col_map[field_name] = col_idx
                    break
        if "model_no" in col_map and len(col_map) >= len(best_map):
            best_row = row_idx
            best_map = col_map
    return best_row, best_map


@dataclass
class ExtractedModel:
    model_no: str
    name: str
    category: str = ""
    maker: str = ""
    material: str = ""
    cost: float = 0.0
    description: str = ""
    photos: list[bytes] = field(default_factory=list)
    _hashes: set[str] = field(default_factory=set, repr=False)

    def add_photo(self, raw: bytes) -> None:
        digest = hashlib.sha256(raw).hexdigest()
        if digest not in self._hashes:
            self._hashes.add(digest)
            self.photos.append(raw)


def parse_catalogue_xlsx(xlsx_bytes: bytes, source_name: str = "workbook.xlsx", require_photos: bool = True) -> dict[str, Any]:
    """Parse an .xlsx file into deduplicated ExtractedModel entries with row-anchored photos."""
    zf = zipfile.ZipFile(io.BytesIO(xlsx_bytes))
    wb = load_workbook(io.BytesIO(xlsx_bytes), data_only=True)
    sheet_paths = _sheet_zip_paths(zf)

    models_by_no: dict[str, ExtractedModel] = {}
    ordered_nos: list[str] = []
    skipped_no_photo = 0
    total_images = 0

    for ws in wb.worksheets:
        sheet_zip = sheet_paths.get(ws.title)
        if not sheet_zip:
            continue
        images_by_row = _extract_sheet_images_by_row(zf, sheet_zip)
        header_row, col_map = _detect_header_and_mapping(ws)
        if not header_row and not images_by_row:
            continue
        # Fallback if a sheet had no explicit header row: assume col 1 (B) holds model_no.
        if not col_map:
            col_map = {"model_no": 1}
        start_row = (header_row + 1) if header_row else 1

        for row_idx, values in enumerate(ws.iter_rows(min_row=start_row, values_only=True), start=start_row):
            model_col = col_map.get("model_no", 1)
            raw_model_no = values[model_col] if values and model_col < len(values) else None
            model_no = _clean_model_no(raw_model_no)
            row_images = images_by_row.get(row_idx, [])
            if not model_no:
                continue
            if require_photos and not row_images:
                skipped_no_photo += 1
                continue

            def cell_str(key: str) -> str:
                idx = col_map.get(key)
                if idx is None or not values or idx >= len(values) or values[idx] is None:
                    return ""
                return str(values[idx]).strip()

            cost_raw = cell_str("cost")
            try:
                cost_val = float(re.sub(r"[^0-9.]", "", cost_raw) or 0)
            except ValueError:
                cost_val = 0.0

            entry = models_by_no.get(model_no)
            if entry is None:
                entry = ExtractedModel(
                    model_no=model_no,
                    name=cell_str("name") or f"Model {model_no}",
                    category=cell_str("category") or "Catalogue",
                    maker=cell_str("maker"),
                    material=cell_str("material"),
                    cost=cost_val,
                    description=cell_str("description"),
                )
                models_by_no[model_no] = entry
                ordered_nos.append(model_no)

            for _, img_bytes in row_images:
                before = len(entry.photos)
                entry.add_photo(img_bytes)
                if len(entry.photos) > before:
                    total_images += 1

    return {
        "source_file": source_name,
        "models": [models_by_no[no] for no in ordered_nos],
        "unique_models": len(ordered_nos),
        "total_images": total_images,
        "skipped_no_photo": skipped_no_photo,
    }
