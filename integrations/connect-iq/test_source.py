"""Offline resource checks and an independent oracle for Monkey C test vectors."""

import re
import unittest
from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path
from xml.etree import ElementTree as ET

ROOT = Path(__file__).resolve().parent


class SourcePreview(unittest.TestCase):
    def test_manifest(self):
        app = ET.parse(ROOT / "manifest.xml").find("{*}application")
        self.assertEqual(app.get("type"), "datafield")
        self.assertEqual(len(app.find("{*}permissions")), 0)
        self.assertEqual(app.find("{*}products/{*}product").get("id"), "fr255m")
        source = (ROOT / "source/PaceGap.mc").read_text()
        self.assertIn("class " + app.get("entry") + " extends Application.AppBase", source)
        self.assertIn("info.elapsedDistance", source)
        self.assertIn("info.elapsedTime", source)
        self.assertNotRegex(source, "Communications|FitContributor|timerTime|Sensor|Position")
        self.assertEqual(ET.parse(ROOT / "resources/icon.svg").getroot().get("width"), "40")

    def test_settings(self):
        prop = ET.parse(ROOT / "resources/properties.xml").find("property")
        field = ET.parse(ROOT / "resources/settings.xml").find("setting")
        self.assertEqual(field.get("propertyKey"), "@Properties." + prop.get("id"))
        self.assertEqual(prop.text, "300")
        config = field.find("settingConfig")
        self.assertEqual((config.get("min"), config.get("max")), ("60", "3600"))
        for folder in ("resources", "resources-rus"):
            labels = ET.parse(ROOT / folder / "strings.xml").findall("string")
            self.assertEqual({item.get("id") for item in labels}, {"Name", "Gap", "Target"})
            self.assertTrue(all(item.text for item in labels))

    def test_vectors(self):
        code = (ROOT / "source/PaceGapTest.mc").read_text()
        cases = re.findall(
            r'Test.assertEqual\("([^"]+)", paceGap\((\d+|null), (\d+|null), (\d+|null)\)\)', code
        )
        self.assertGreaterEqual(len(cases), 10)
        for display, distance, elapsed, pace in cases:
            expected = "--"
            if "null" not in (distance, elapsed, pace) and 60 <= int(pace) <= 3600:
                delta = (Decimal(elapsed) - Decimal(distance) * Decimal(pace)) / 1000
                seconds = int(delta.quantize(Decimal(1), rounding=ROUND_HALF_UP))
                expected = f"{seconds:+d}" if seconds else "0"
            self.assertEqual(display, expected, (distance, elapsed, pace))


if __name__ == "__main__":
    unittest.main()
