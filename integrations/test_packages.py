"""Offline checks for the actual ZIP contents and MCP Registry entry."""

import json
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parent
REPO = "https://github.com/dream77r/endurance-hunters"
SERVER = "https://endurance-hunters.org/api/mcp"
OAUTH = "https://endurance-hunters.org/api/v1/oauth/"
SITE = "https://endurance-hunters.ru/en/"
CALCULATORS = {
    "sports-tools",
    "running-pace",
    "triathlon-splits",
    "watts-per-kg",
    "swimming-css",
    "workout-builder",
    "workout-export",
    "training-data-import",
}


class Packages(unittest.TestCase):
    def test_registry(self):
        server = json.loads((ROOT / "server.json").read_text())
        self.assertEqual(server["name"], "io.github.dream77r/endurance-hunters")
        self.assertEqual(server["repository"], {"url": REPO, "source": "github"})
        self.assertEqual(server["remotes"], [{"type": "streamable-http", "url": SERVER}])
        self.assertLessEqual(len(server["description"]), 100)
        self.assertRegex(server["version"], r"^\d+\.\d+\.\d+$")

    def test_packages(self):
        with tempfile.TemporaryDirectory() as out:
            subprocess.run([sys.executable, ROOT / "build.py", out], check=True)
            for target in ("openai", "calculators", "claude"):
                with (
                    self.subTest(target=target),
                    ZipFile(Path(out) / f"endurance-hunters-{target}.zip") as archive,
                ):
                    self.check_package(archive, target)

    def check_package(self, archive, target):
        connected = target != "calculators"
        claude = target == "claude"
        manifest = ".claude-plugin/plugin.json" if claude else ".codex-plugin/plugin.json"
        plugin = json.loads(archive.read(manifest))
        slug = "endurance-hunters" if connected else "endurance-hunters-calculators"
        self.assertEqual(plugin["name"], slug)
        self.assertEqual(plugin["repository"], REPO)
        self.assertEqual(plugin["license"], "AGPL-3.0-only")
        self.assertRegex(plugin["version"], r"^\d+\.\d+\.\d+$")
        self.assertTrue(plugin["author"]["name"] and plugin["description"])
        skills = CALCULATORS | ({"training-week", "plan-vs-actual", "race-preparation"} if connected else set())
        expected = {"LICENSE", manifest}
        if claude:
            skills.discard("sports-tools")
        else:
            for name in ("engine.ts", "catalog.ts", "registry.ts", "schema.ts", "cli.ts"):
                expected.add("skills/sports-tools/scripts/" + name)
        for name in skills:
            path = f"skills/{name}/SKILL.md"
            expected.add(path)
            self.assertEqual(archive.read(path), (ROOT / path).read_bytes())
            _, header, body = archive.read(path).decode().split("---", 2)
            if path == "skills/training-week/SKILL.md":
                self.assertIn("at most 3 pages", body)
            self.assertIn(f"name: {name}", header.splitlines())
            self.assertRegex(header, r"\ndescription: \S")
            self.assertTrue(body.strip())
        if claude:
            expected.update({"README.md", ".claude-plugin/icon.png"})
            self.assertEqual(plugin["privacyPolicyUrl"], SITE + "privacy")
            self.assertEqual(plugin["icon"], "./.claude-plugin/icon.png")
            png = archive.read(".claude-plugin/icon.png")
            self.assertTrue(png.startswith(b"\x89PNG\r\n\x1a\n"))
            self.assertEqual(png[16:24], (512).to_bytes(4, "big") * 2)
            self.assertGreaterEqual(len(archive.read("README.md").split()), 40)
        else:
            expected.add("assets/icon.svg")
            self.assertEqual(plugin["skills"], "./skills/")
            ui = plugin["interface"]
            for key in ("displayName", "shortDescription"):
                self.assertTrue(0 < len(ui[key]) <= 30)
            for key in ("composerIcon", "logo"):
                self.assertEqual(ui[key], "./assets/icon.svg")
            self.assertEqual(ui["websiteURL"], SITE)
            self.assertEqual(ui["privacyPolicyURL"], SITE + "privacy")
            self.assertEqual(ui["supportURL"], SITE + "ai#support")
            if connected:
                self.assertEqual(plugin["mcpServers"], "./.mcp.json")
                cases = plugin["extensions"]["com.openai"]["review"]["test_cases"]
                self.assertEqual(len(cases["positive"]), 5)
                self.assertEqual(len(cases["negative"]), 3)
            else:
                self.assertNotIn("mcpServers", plugin)
                self.assertNotIn("review", plugin.get("extensions", {}).get("com.openai", {}))
        if connected:
            expected.add(".mcp.json")
            server: dict[str, object] = {"type": "http", "url": SERVER}
            if not claude:
                auth = {
                    "type": "oauth",
                    "registrationUrl": OAUTH + "register",
                    "authorizationUrl": OAUTH + "authorize",
                    "tokenUrl": OAUTH + "token",
                    "client": {"mode": "dcr"},
                    "baseScopes": ["read:activities"],
                }
                server["extensions"] = {"com.openai": {"auth": auth}}
            self.assertEqual(json.loads(archive.read(".mcp.json")), {"mcpServers": {slug: server}})
        self.assertCountEqual(archive.namelist(), expected)
        self.assertIsNone(archive.testzip())
