"""Run with python3 scripts/test_public_referrals.py."""

import json
import unittest

from public_referrals import PATHS, report


def event(uri="/", ref=None, status=200, method="GET", host="endurance-hunters.org"):
    return json.dumps({
        "status": status,
        "request": {
            "host": host, "uri": uri, "method": method,
            "headers": {"Referer": [ref]} if ref else {},
        },
    })


class PublicReferralsTests(unittest.TestCase):
    def test_paths(self):
        paths = [prefix + path for prefix in ("", "/en")
                 for path in ("/", "/tools", "/workouts", "/library", "/ai", "/privacy")]
        self.assertEqual(report(event(path) for path in paths),
                         {(path, "unknown"): 1 for path in paths})

    def test_resources(self):
        self.assertEqual(len(PATHS), 106)
        self.assertEqual(report([
            event("/tools/pace?discard"),
            event("/en/guides/10k-pacing", "https://community.obsidian.md/test"),
            event("/widgets"), event("/workouts/builder"),
            event("/tools/name-from-user"), event("/guides/private"),
            event("/tools/pace/123"), event("/en/workouts/1234"),
        ]), {
            ("/tools/pace", "unknown"): 1, ("/en/guides/10k-pacing", "extensions"): 1,
            ("/widgets", "unknown"): 1, ("/workouts/builder", "unknown"): 1,
        })

    def test_filtered(self):
        self.assertFalse(report([
            "malformed", "[]", '{"request":[]}', event("/settings"), event("/en"),
            event("//tools"), event("/en/tools/"), event("/api?path=/"),
            event(status=304), event(method="POST"), event(host="endurance-hunters.org.example"),
        ]))

    def test_groups(self):
        events = [
            event("/tools?query=discard", "https://www.google.com/search?q=discard"),
            event("/tools", "https://yandex.ru/", host="endurance-hunters.ru"),
            event("/tools", "https://ChatGPT.com/share/discard"),
            event("/tools", "https://github.com/owner/repository"),
            event("/tools", "https://www.strava.com:443/"),
            event("/tools", "https://endurance-hunters.ru/en/"),
            event("/tools", "https://github.com.example/"),
            event("/tools", "https://evilgithub.com/"),
            event("/tools", "https://github.com@example.org/"),
            event("/tools", "https://[invalid"),
        ]
        self.assertEqual(report(events), {
            ("/tools", "search"): 2, ("/tools", "ai"): 1,
            ("/tools", "github"): 1, ("/tools", "sport"): 1,
            ("/tools", "internal"): 1, ("/tools", "other"): 2,
            ("/tools", "unknown"): 2,
        })


if __name__ == "__main__":
    unittest.main()
