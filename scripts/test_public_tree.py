"""Run with python3 scripts/test_public_tree.py."""

import unittest

from public_tree import private_path, private_text


class PublicationTests(unittest.TestCase):
    def test_github_merge_metadata(self):
        from public_tree import public_email

        bot = "noreply@" + "github.com"
        self.assertTrue(public_email(bot))
        self.assertFalse(private_text("GitHub <" + bot + ">"))
        self.assertFalse(public_email("person@" + "github.com"))
        self.assertTrue(private_text("person@" + "github.com"))
        self.assertFalse(public_email("person@" + "mail.invalid"))
        self.assertFalse(public_email("hello@endurance-hunters.org"))
        self.assertTrue(public_email("maintainer@users.noreply.github.com"))

    def test_paths(self):
        self.assertTrue(private_path("private/person@" + "mail.invalid.txt"))
        for path in (
            ".env",
            "sub/.env.dev",
            "data/ride.json",
            "ee/src.rs",
            "docs/plans/log.md",
            "backup.db",
            "private.fit",
            "export.tcx",
            "PROJECT.md",
            "logs/session.har",
            ".ssh/id_ed25519",
        ):
            self.assertTrue(private_path(path), path)
        for path in (".env.example", "src/user.py", "Cargo.lock"):
            self.assertFalse(private_path(path), path)

    def test_content(self):
        self.assertFalse(private_text("privacy@endurance-hunters.org"))
        self.assertTrue(private_text("person@" + "endurance-hunters.org"))
        self.assertTrue(private_text("person@" + "mail.invalid"))
        self.assertTrue(private_text("/home/" + "user/work"))
        self.assertTrue(private_text("thr_" + "123456abcd"))
        self.assertFalse(private_text("maintainer@users.noreply.github.com"))
        self.assertFalse(private_text("demo@example.org"))


if __name__ == "__main__":
    unittest.main()
