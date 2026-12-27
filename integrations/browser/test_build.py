"""Check both offline extension distributions and keep the Chromium manifest portable."""

import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import UUID
from zipfile import ZipFile

from build import build


class DistributionTests(unittest.TestCase):
    def test_firefox_opt_in_isolated_to_manifest(self):
        with TemporaryDirectory() as tmp:
            bundles = []
            for name in ("chromium", "firefox"):
                archive = Path(tmp) / (name + ".zip")
                build(archive, firefox=name == "firefox")
                with ZipFile(archive) as package:
                    files = {member: package.read(member) for member in package.namelist()}
                    self.assertIn("track.mjs", files)
                    packages_manifest = json.loads(files.pop("manifest.json"))
                    for key in ("permissions", "host_permissions", "content_scripts", "background"):
                        self.assertNotIn(key, packages_manifest)
                    bundles.append((files, packages_manifest))
            chromium, firefox = bundles
            self.assertNotIn("browser_specific_settings", chromium[1])
            settings = firefox[1].pop("browser_specific_settings")["gecko"]
            self.assertEqual(settings["id"], "{" + str(UUID(settings["id"])) + "}")
            self.assertEqual(settings["data_collection_permissions"], {"required": ["none"]})
            self.assertEqual(chromium, firefox)
