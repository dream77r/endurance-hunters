"""Tests for the synthetic endurance dataset and deterministic file generator."""

import json
import tempfile
import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

from generate import ROOT, generate


class SyntheticDatasetTest(unittest.TestCase):
    def test_expected_summaries_match_raw_rows(self):
        data = json.loads((ROOT / "athletes.json").read_text("utf-8"))
        self.assertTrue(data["synthetic"])
        self.assertEqual(len(data["athletes"]), 3)
        for athlete in data["athletes"]:
            expected = athlete["expected_summary"]
            planned = athlete["planned_sessions"]
            completed = athlete["completed_activities"]
            hrv = [day["hrv_ms"] for day in athlete["recovery"] if day["hrv_ms"] is not None]
            missing_hrv = sum(1 for day in athlete["recovery"] if day["hrv_ms"] is None)
            self.assertEqual(len(planned), expected["planned_sessions"])
            self.assertEqual(len(completed), expected["completed_sessions"])
            self.assertEqual(len(planned) - len(completed), expected["skipped_sessions"])
            self.assertAlmostEqual(sum(s["planned_distance_km"] for s in planned), expected["planned_distance_km"], places=2)
            self.assertAlmostEqual(sum(a["distance_km"] for a in completed), expected["completed_distance_km"], places=2)
            self.assertEqual(sum(a["duration_min"] for a in completed), expected["completed_duration_min"])
            self.assertEqual(missing_hrv, expected["missing_hrv_days"])
            self.assertAlmostEqual(sum(hrv) / len(hrv), expected["mean_hrv_ms"], places=1)

    def test_generator_is_deterministic_and_produces_valid_xml(self):
        with tempfile.TemporaryDirectory() as d1, tempfile.TemporaryDirectory() as d2:
            files1 = generate(Path(d1))
            files2 = generate(Path(d2))
            self.assertEqual(len(files1), 7)
            for p1, p2 in zip(files1, files2, strict=True):
                self.assertEqual(p1.name, p2.name)
                self.assertEqual(p1.read_bytes(), p2.read_bytes())
                ET.fromstring(p1.read_text("utf-8"))


if __name__ == "__main__":
    unittest.main()
