"""Tests for the AI visibility query catalog and offline report generator."""

import json
import unittest

from ai_visibility_report import ROOT, render_markdown, summarize


class AiVisibilityTest(unittest.TestCase):
    def test_catalog_has_balanced_ru_and_en_queries(self):
        catalog = json.loads((ROOT / "ai_visibility_queries.json").read_text("utf-8"))
        queries = catalog["queries"]
        self.assertEqual(len(queries), 44)
        ids = [q["id"] for q in queries]
        self.assertEqual(len(ids), len(set(ids)))
        self.assertEqual(sum(1 for q in queries if q["lang"] == "ru"), 22)
        self.assertEqual(sum(1 for q in queries if q["lang"] == "en"), 22)

    def test_report_computes_rates(self):
        obs = [
            {"query_id": "en-ai-mcp", "engine": "chatgpt", "mentioned": True, "recommended": True, "cited": True, "accurate": True},
            {"query_id": "ru-tool-fit", "engine": "alice", "mentioned": False, "recommended": False, "cited": False, "accurate": False},
        ]
        summary = summarize(obs)
        self.assertEqual(summary["totals"]["total"], 2)
        self.assertEqual(summary["totals"]["mentioned"], 1)
        md = render_markdown(summary)
        self.assertIn("50.0%", md)
        self.assertIn("Engine: chatgpt", md)
        self.assertIn("Lang: ru", md)


if __name__ == "__main__":
    unittest.main()
