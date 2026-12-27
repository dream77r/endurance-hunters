"""Validate self-hosted deployment templates without requiring Docker."""

import json
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent


class SelfHostedTemplatesTest(unittest.TestCase):
    def test_runtipi_config(self):
        cfg = json.loads((ROOT / "runtipi/config.json").read_text("utf-8"))
        self.assertEqual(cfg["id"], "endurance-hunters")
        self.assertEqual(cfg["port"], 8080)
        self.assertEqual(cfg["source"], "https://github.com/dream77r/endurance-hunters")
        env_vars = {field["env_variable"] for field in cfg["form_fields"]}
        self.assertEqual(env_vars, {"EH_DB_PASSWORD", "EH_SECRET_KEY"})

    def test_compose_templates_reference_ghcr_and_timescale(self):
        for rel in (
            "docker-compose.ghcr.yml",
            "casaos/docker-compose.yml",
            "runtipi/docker-compose.yml",
            "coolify/docker-compose.yml",
        ):
            text = (ROOT / rel).read_text("utf-8")
            with self.subTest(template=rel):
                self.assertIn("timescale/timescaledb:latest-pg17", text)
                self.assertIn("ghcr.io/dream77r/endurance-hunters-api", text)
                self.assertIn("ghcr.io/dream77r/endurance-hunters-web", text)
                self.assertIn("STORAGE_LOCAL_PATH: /data/activities", text)
                self.assertNotIn("garmin", text.lower())

    def test_containers_workflow_exists(self):
        wf = (ROOT / "containers.workflow.yml.example").read_text("utf-8")
        self.assertIn("ghcr.io", wf)
        self.assertIn("AGPL-3.0-only", wf)
        self.assertIn("deploy/Dockerfile.api", wf)
        self.assertIn("deploy/Dockerfile.web", wf)


if __name__ == "__main__":
    unittest.main()
