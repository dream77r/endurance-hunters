"""Offline checks with PyYAML and Jinja2. No Home Assistant server required."""
import unittest
from pathlib import Path

import yaml
from jinja2 import StrictUndefined
from jinja2.sandbox import SandboxedEnvironment

ROOT = Path(__file__).parent
IDS = ["input_number.eh_power", "input_number.eh_weight"]


def load(name):
    return yaml.safe_load((ROOT / name).read_text(encoding="utf-8"))


class DashboardTests(unittest.TestCase):
    def test_helpers(self):
        config = load("helpers.yaml")
        self.assertEqual(list(config), ["input_number"])
        helpers = config["input_number"]
        self.assertEqual(["input_number." + key for key in helpers], IDS)
        for values in helpers.values():
            self.assertEqual(values["mode"], "box")
            self.assertEqual(values["min"], 0)
            self.assertEqual(values["initial"], 0)
        self.assertEqual(helpers["eh_power"]["unit_of_measurement"], "W")
        self.assertEqual(helpers["eh_weight"]["unit_of_measurement"], "kg")

    def test_cards(self):
        for lang, unit, prefix in [("ru", "Вт/кг", ""), ("en", "W/kg", "/en")]:
            with self.subTest(lang=lang):
                card = load(f"card-{lang}.yaml")
                self.assertEqual(card["type"], "vertical-stack")
                inputs, result, links = card["cards"]
                self.assertEqual(inputs["type"], "entities")
                self.assertEqual([row["entity"] for row in inputs["entities"]], IDS)
                self.assertEqual(result["type"], "markdown")
                self.assertEqual(result["entity_id"], IDS)
                self.assertEqual(links["type"], "horizontal-stack")
                buttons = links["cards"]
                self.assertEqual(len(buttons), 2)
                for button, path in zip(buttons, ["/workouts", "/tools"], strict=True):
                    self.assertEqual(button["type"], "button")
                    self.assertEqual(button["tap_action"], {
                        "action": "url",
                        "url_path": "https://endurance-hunters.ru" + prefix + path,
                    })
                env = SandboxedEnvironment(undefined=StrictUndefined)
                template = env.from_string(result["content"])
                for watts, kg, value in [
                    ("240", "75", "3.20"), ("250", "74.5", "3.36"), ("0", "75", "0.00"),
                    ("120", "0", None), ("unknown", "75", None), ("120", "unavailable", None),
                    ("-1", "75", None), ("240", "-1", None),
                ]:
                    states = dict(zip(IDS, [watts, kg], strict=True))
                    output = template.render(states=states.__getitem__).strip()
                    if value is None:
                        self.assertTrue(output)
                        self.assertNotIn(unit, output)
                    else:
                        self.assertIn(f"{value} {unit}", output)


if __name__ == "__main__":
    unittest.main()
