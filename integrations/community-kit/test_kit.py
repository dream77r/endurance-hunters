"""Offline format and numerical checks for the generated distribution."""

import csv
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent


class CommunityKit(unittest.TestCase):
    def test_distribution(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp)
            cmd = [sys.executable, ROOT / "build.py", out]
            subprocess.run(cmd, check=True)
            archive = out / "endurance-hunters-community-kit.zip"
            original = archive.read_bytes()
            subprocess.run(cmd, check=True)
            self.assertEqual(original, archive.read_bytes())
            with ZipFile(archive) as bundle:
                self.assertEqual(
                    set(bundle.namelist()),
                    {
                        "training-log.xlsx",
                        "training-log.csv",
                        "README.md",
                        "README.ru.md",
                        "splits.n8n.json",
                        "workout.md",
                        "shortcuts.md",
                    },
                )
                for name in bundle.namelist():
                    self.assertEqual(bundle.read(name), (out / name).read_bytes())
            with (out / "training-log.csv").open(encoding="utf-8-sig") as stream:
                rows = list(csv.DictReader(stream))
            self.assertEqual([r["Delta min"] for r in rows], ["2", "-5", ""])
            self.assertEqual(rows[-1]["Actual min"], "")
            with ZipFile(out / "training-log.xlsx") as book:
                for name in book.namelist():
                    ET.fromstring(book.read(name))
                sheet = ET.fromstring(book.read("xl/worksheets/sheet1.xml"))
                cells = {c.get("r"): c for c in sheet.findall(".//{*}c")}
                for i, row in enumerate(rows, 2):
                    self.assertEqual(cells[f"E{i}"].findtext("{*}v"), row["Delta min"])
                self.assertEqual(
                    cells["E101"].findtext("{*}f"), 'IF(COUNT(C101:D101)=2,D101-C101,"")'
                )
            self.assertIn("{{date:YYYY-MM-DD}}", (out / "workout.md").read_text())

    def test_splits(self):
        flow = json.loads((ROOT / "splits.n8n.json").read_text())
        self.assertFalse(flow["active"])
        trigger, code = flow["nodes"]
        self.assertEqual(trigger["type"], "n8n-nodes-base.manualTrigger")
        self.assertEqual(code["type"], "n8n-nodes-base.code")
        self.assertEqual(flow["connections"][trigger["name"]]["main"][0][0]["node"], code["name"])
        script = code["parameters"]["jsCode"]
        for meters, seconds, count in [(21097.5, 7200, 22), (5000, 1400, 5), (400, 90, 1)]:
            run = script.replace("21097.5", str(meters)).replace("7200", str(seconds))
            output = subprocess.check_output(
                ["node", "-e", "console.log(JSON.stringify((()=>{" + run + "})()))"]
            )
            splits = [item["json"] for item in json.loads(output)]
            self.assertEqual(len(splits), count)
            self.assertEqual(splits[-1]["meters"], meters)
            self.assertEqual(sum(s["splitSeconds"] for s in splits), seconds)
            self.assertEqual(splits[-1]["elapsedSeconds"], seconds)


if __name__ == "__main__":
    unittest.main()
