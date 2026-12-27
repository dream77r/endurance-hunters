"""Validate both dashboard snippets offline, using the existing test dependencies."""

import re
import unittest

from jinja2 import StrictUndefined
from jinja2.sandbox import SandboxedEnvironment
from test_dashboard import load

FIELDS = [
    f"eh_{sport}_{metric}" for sport in ("run", "bike", "swim") for metric in ("plan", "actual")
]
IDS = ["input_text." + field for field in FIELDS]


class WeeklyTests(unittest.TestCase):
    def test_package_only_declares_six_optional_text_inputs(self):
        package = load("eh_weekly.yaml")
        self.assertEqual(list(package), ["input_text"])
        self.assertEqual(list(package["input_text"]), FIELDS)
        for helper in package["input_text"].values():
            self.assertNotIn("initial", helper)
            self.assertEqual((helper["min"], helper["max"]), (0, 4))
            for value in ("", "0", "9999"):
                self.assertTrue(re.fullmatch(helper["pattern"], value))
            for value in ("-1", "3.5", "10000"):
                self.assertFalse(re.fullmatch(helper["pattern"], value))

    def test_cards(self):
        for lang, total in (("ru", "Итого"), ("en", "Total")):
            with self.subTest(lang=lang):
                self.check_card(lang, total)

    def check_card(self, lang, total):
        card = load(f"weekly-{lang}.yaml")
        self.assertNotIn("http", str(card))
        form, summary = card["cards"]
        self.assertEqual([row["entity"] for row in form["entities"]], IDS)
        self.assertEqual(summary["entity_id"], IDS)
        template = SandboxedEnvironment(undefined=StrictUndefined).from_string(summary["content"])

        def render(*values):
            data = dict(zip(IDS, values, strict=True))
            lines = template.render(states=data.__getitem__).strip().splitlines()
            rows = [line for line in lines if line.startswith("|")]
            self.assertEqual(len(rows), 6)
            self.assertEqual(lines.index(rows[-1]) - lines.index(rows[0]), 5)
            self.assertIn(total, rows[-1])
            return [[cell.strip() for cell in row.split("|")[2:-1]] for row in rows[2:]]

        # Surplus cycling cannot cancel a short run.
        self.assertEqual(
            render("90", "50", "60", "80", "30", "0"),
            [
                ["90", "50", "40"],
                ["60", "80", "0"],
                ["30", "0", "30"],
                ["180", "130", "70"],
            ],
        )
        self.assertEqual(render(*(["0"] * 6))[-1], ["0", "0", "0"])
        self.assertEqual(render(*([""] * 6))[-1], ["—", "—", "—"])
        for invalid in ("", "unknown", "unavailable", "-1", "1.2", "1e3", "10000", "NaN", "[x]"):
            rows = render("90", invalid, "60", "80", "30", "0")
            self.assertEqual(rows[0], ["90", "—", "—"])
            self.assertEqual(rows[-1], ["180", "—", "—"])
            self.assertEqual(render(invalid, "0", "60", "80", "30", "0")[-1], ["—", "80", "—"])
