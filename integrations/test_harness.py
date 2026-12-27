"""Test the standalone export without loading any developer credentials."""
import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent
SKILLS = {
    "plan-vs-actual",
    "training-week",
    "running-pace",
    "watts-per-kg",
    "triathlon-splits",
    "swimming-css",
    "workout-builder",
    "workout-export",
    "training-data-import",
    "race-preparation",
}


class Harness(unittest.TestCase):
    def test_release(self):
        with tempfile.TemporaryDirectory() as parent:
            out = Path(parent) / "release"
            cmd = [sys.executable, str(ROOT / "export_tools.py"), str(out)]
            subprocess.run(cmd, check=True)
            self.assertNotEqual(subprocess.run(cmd, capture_output=True).returncode, 0)
            files = list(out.rglob("*"))
            self.assertFalse(any(p.is_symlink() or p.name in {".env", ".git", "node_modules", "dist"} for p in files))
            self.assertEqual((out / "LICENSE").read_bytes(), (ROOT.parent / "LICENSE").read_bytes())
            self.assertEqual({p.parent.name for p in (out / "skills").glob("*/SKILL.md")}, SKILLS)
            for path in out.rglob("SKILL.md"):
                self.assertEqual(path.read_bytes(), (ROOT / "skills" / path.parent.name / "SKILL.md").read_bytes())
            self.assertFalse((out / ".mcp.json").exists())
            manifest = json.loads((out / "package.json").read_text())
            self.assertEqual(manifest["name"], "bb-plugin-endurance-hunters")
            self.assertTrue((out / manifest["bb"]["server"]).is_file())
            market = json.loads((out / ".agents/plugins/marketplace.json").read_text())
            self.assertEqual(market["name"], "endurance-tools")
            self.assertEqual({p["name"] for p in market["plugins"]},
                             {"endurance-hunters", "endurance-hunters-calculators"})
            for plugin in market["plugins"]:
                directory = (out / plugin["source"]["path"]).resolve()
                self.assertTrue(directory.is_relative_to(out))
                meta = json.loads((directory / ".codex-plugin/plugin.json").read_text())
                self.assertEqual(meta["name"], plugin["name"])
                diary = plugin["name"] == "endurance-hunters"
                self.assertEqual((directory / ".mcp.json").exists(), diary)
                self.assertEqual(len(list(directory.glob("skills/*/SKILL.md"))), 10 if diary else 7)
                self.assertEqual(plugin["policy"]["installation"], "AVAILABLE")

    def test_install_docs(self):
        for path in ["README.md", "docs/ru/README.md", "integrations/TOOLS.md"]:
            text = (ROOT.parent / path).read_text()
            self.assertIn("skills@1.12.2 add dream77r/endurance-hunters", text)
            self.assertIn("https://endurance-hunters.ru/", text)
