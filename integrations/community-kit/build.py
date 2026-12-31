"""Create an offline starter kit from fixed, fictional examples only."""

import csv
import sys
from pathlib import Path
from xml.sax.saxutils import escape
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent
COLUMNS = ("Session", "Date ISO", "Plan min", "Actual min", "Delta min", "Notes")
SAMPLES = [
    ("Run", "2030-01-07", 30, 32, "Park loop"),
    ("Bike", "2030-01-08", 60, 55, "Indoor"),
    ("Swim", "2030-01-10", 40, None, "Planned"),
]
FILES = ("README.md", "README.ru.md", "workout.md", "shortcuts.md", "splits.n8n.json")
MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
TYPES = "application/vnd.openxmlformats-officedocument.spreadsheetml"


def pack(path, entries):
    with ZipFile(path, "w") as archive:
        for name, data in entries.items():
            info = ZipInfo(name)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data, compress_type=ZIP_DEFLATED)


def relationship(kind, target):
    return (
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        f'<Relationship Id="rId1" Type="{REL}/{kind}" Target="{target}"/></Relationships>'
    )


def worksheet(rows):
    body = []
    for i in range(1, 102):
        cells = []
        values = rows[i - 1] if i <= len(rows) else [None] * len(COLUMNS)
        for col, value in zip("ABCDEF", values, strict=True):
            ref = f"{col}{i}"
            if col == "E" and i > 1:
                kind = "str" if value is None else "n"
                cached = "" if value is None else value
                cells.append(
                    f'<c r="{ref}" t="{kind}"><f>IF(COUNT(C{i}:D{i})=2,D{i}-C{i},"")</f>'
                    f"<v>{cached}</v></c>"
                )
            elif isinstance(value, str):
                cells.append(f'<c r="{ref}" t="inlineStr"><is><t>{escape(value)}</t></is></c>')
            elif value is not None:
                cells.append(f'<c r="{ref}"><v>{value}</v></c>')
        body.append(f'<row r="{i}">{"".join(cells)}</row>')
    return (
        f'<worksheet xmlns="{MAIN}"><sheetViews><sheetView workbookViewId="0">'
        '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>'
        '</sheetView></sheetViews><cols><col min="1" max="5" width="17" customWidth="1"/>'
        '<col min="6" max="6" width="42" customWidth="1"/></cols>'
        f'<sheetData>{"".join(body)}</sheetData><autoFilter ref="A1:F101"/></worksheet>'
    )


def build(out):
    out.mkdir(parents=True, exist_ok=True)
    rows = [COLUMNS]
    for name, day, plan, actual, notes in SAMPLES:
        delta = None if actual is None else actual - plan
        rows.append((name, day, plan, actual, delta, notes))
    with (out / "training-log.csv").open("w", newline="", encoding="utf-8-sig") as stream:
        csv.writer(stream).writerows(rows)
    pack(
        out / "training-log.xlsx",
        {
            "[Content_Types].xml": (
                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
                '<Default Extension="rels" '
                'ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
                '<Default Extension="xml" ContentType="application/xml"/>'
                f'<Override PartName="/xl/workbook.xml" ContentType="{TYPES}.sheet.main+xml"/>'
                f'<Override PartName="/xl/worksheets/sheet1.xml" '
                f'ContentType="{TYPES}.worksheet+xml"/></Types>'
            ),
            "_rels/.rels": relationship("officeDocument", "xl/workbook.xml"),
            "xl/workbook.xml": (
                f'<workbook xmlns="{MAIN}" xmlns:r="{REL}"><bookViews><workbookView/></bookViews>'
                '<sheets><sheet name="Training" sheetId="1" r:id="rId1"/></sheets>'
                '<calcPr calcId="0" fullCalcOnLoad="1"/></workbook>'
            ),
            "xl/_rels/workbook.xml.rels": relationship("worksheet", "worksheets/sheet1.xml"),
            "xl/worksheets/sheet1.xml": worksheet(rows),
        },
    )
    for name in FILES:
        (out / name).write_bytes((ROOT / name).read_bytes())
    pack(
        out / "endurance-hunters-community-kit.zip",
        {
            name: (out / name).read_bytes()
            for name in (*FILES, "training-log.xlsx", "training-log.csv")
        },
    )


if __name__ == "__main__":
    build(Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "dist")
