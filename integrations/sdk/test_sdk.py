"""Transport doubles only. No DNS, credentials, diary or HTTP server required."""

import json
import unittest
from datetime import UTC, date, timedelta, timezone
from unittest.mock import Mock, patch

from endurance_hunters import Client, ReadError, summarize

MONDAY = date(2026, 1, 5)
FAKE = "eh_pat_" + "0" * 8 + "_" + "x" * 43
ROW = {
    "id": "a",
    "start_at": "2026-01-04T23:30:00Z",
    "sport": "run",
    "distance_m": 5000,
    "duration_sec": 1500,
    "name": "private",
    "stages": [{"distance_m": 900}],
}
ZONE = timezone(timedelta(hours=1))


def response(body, status=200):
    fake = Mock(status=status)
    fake.read.return_value = json.dumps(body).encode()
    return fake


class ClientTests(unittest.TestCase):
    def setUp(self):
        self.connection = self.enterContext(patch("endurance_hunters.HTTPSConnection"))
        self.transport = self.connection.return_value
        self.client = Client("https://journal.example:8443")

    def test_status_never_sends_credentials(self):
        self.transport.getresponse.return_value = response(
            {
                "demo_enabled": True,
                "passkey_enabled": True,
                "telegram_enabled": False,
                "email_registration_enabled": False,
                "unexpected": "private",
            }
        )
        self.assertEqual(self.client.status()["demo_enabled"], True)
        self.connection.assert_called_once_with("journal.example", 8443, timeout=10)
        self.transport.request.assert_called_once_with(
            "GET", "/api/v1/public/status", headers={"Accept": "application/json"}
        )
        self.transport.close.assert_called_once()

    def test_invalid_host_token_or_date_fail_before_connect(self):
        for origin in (
            "http://journal.example",
            "https://user@example.test",
            "https://x.example/path",
            "https://x.example?q=a",
            "https://x.example#hash",
            "https://example.com\n",
            "https://user:password@example.org",
            "https://x.example:0",
            "https://x.example:99999",
        ):
            with self.assertRaises(ValueError):
                Client(origin)
        for token in ("", "session", "eh_oauth_123", FAKE + "\n"):
            with self.assertRaises(ValueError):
                self.client.week(MONDAY, zone=UTC, token=token)
        with self.assertRaises(ValueError):
            self.client.week(MONDAY + timedelta(days=1), zone=UTC, token=FAKE)
        self.connection.assert_not_called()

    def test_only_weekly_aggregates_survive(self):
        self.transport.getresponse.return_value = response(
            {
                "activities": [ROW, ROW, {**ROW, "id": "b", "start_at": None}],
                "by_sport": {"run": {"distance_m": 90000}},
            }
        )
        result = self.client.week(MONDAY, zone=ZONE, token=FAKE)
        self.transport.request.assert_called_once_with(
            "GET",
            "/api/v1/ai/context/history?limit=20&offset=0",
            headers={"Accept": "application/json", "Authorization": "Bearer " + FAKE},
        )
        self.assertEqual(result.sports["run"].distance_m, 5000)
        self.assertEqual(result.sports["run"].sessions, 1)
        self.assertEqual(result.undated, 1)
        self.assertIsNone(result.remaining_minutes(40))
        self.assertNotIn("private", repr(result))
        self.assertNotIn(FAKE, repr(self.client))

    def test_redirect_denial_and_io_errors_are_opaque(self):
        for status in (302, 401, 403, 500):
            self.transport.getresponse.return_value = response({"detail": FAKE}, status)
            with self.assertRaises(ReadError) as caught:
                self.client.week(MONDAY, zone=UTC, token=FAKE)
            self.assertNotIn(FAKE, str(caught.exception))
            self.transport.getresponse.return_value.read.assert_not_called()
        self.assertEqual(self.transport.request.call_count, 4)
        self.transport.getresponse.side_effect = OSError(FAKE)
        with self.assertRaises(ReadError) as caught:
            self.client.week(MONDAY, zone=UTC, token=FAKE)
        self.assertIsNone(caught.exception.__context__)
        self.assertNotIn(FAKE, str(caught.exception))

    def test_bounds_pagination_and_detects_repeated_pages(self):
        page = [{**ROW, "id": str(i)} for i in range(20)]
        self.transport.getresponse.return_value = response({"activities": page})
        report = self.client.week(MONDAY, zone=ZONE, token=FAKE)
        self.assertFalse(report.covered)
        self.assertEqual(self.transport.request.call_count, 2)
        self.assertEqual(report.sports["run"].sessions, 20)
        self.assertIsNone(report.remaining_minutes(600))
        self.transport.getresponse.side_effect = [
            response({"activities": [{**row, "id": f"{i}-{row['id']}"} for row in page]})
            for i in range(3)
        ]
        report = self.client.week(MONDAY, zone=ZONE, token=FAKE)
        self.assertFalse(report.covered)
        self.assertEqual(report.sports["run"].sessions, 60)

    def test_bad_responses_do_not_escape(self):
        for raw in (b"[", b"null", b"{}", b"x" * 2_000_000):
            self.transport.getresponse.return_value.read.return_value = raw
            with self.assertRaises(ReadError):
                self.client.week(MONDAY, zone=UTC, token=FAKE)


class OfflineTests(unittest.TestCase):
    def test_time_zone_and_missing_values(self):
        rows = [ROW, {**ROW, "id": "next", "start_at": "2026-01-11T23:01:00Z"}]
        report = summarize(rows, MONDAY, zone=ZONE)
        self.assertEqual(report.remaining_minutes(40), 15)
        self.assertEqual(report.remaining_minutes(20), -5)
        self.assertFalse(summarize([ROW], MONDAY, zone=UTC).sports)
        for missing in (None, -10, True, float("inf")):
            report = summarize(
                [{**ROW, "distance_m": 0, "duration_sec": missing}], MONDAY, zone=ZONE
            )
            self.assertEqual(report.sports["run"].distance_m, 0)
            self.assertIsNone(report.sports["run"].duration_sec)
            self.assertIsNone(report.remaining_minutes(20))
