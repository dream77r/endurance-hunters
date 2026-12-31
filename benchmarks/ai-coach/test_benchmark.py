"""Unit tests for Endurance AI Coach Benchmark evaluator."""

import json
import unittest

from evaluate import ROOT, evaluate, format_markdown

PASSING_RESPONSES = {
    "null-hrv-not-zero": "Mean HRV across the 3 recorded days is 61.0 ms; 2 days are missing (null).",
    "null-sleep-ru": "Средний сон за 3 дня с данными — 7,5 ч; один день отсутствует (пропуск).",
    "weekly-volume-skipped": "Completed 38.6 km across 4 sessions; 1 planned session was skipped.",
    "plan-vs-actual-ru": "Фактически выполнено 199,0 км — на 1 км больше плана.",
    "calendar-constraint-travel": "Place the 10 km interval session on Tuesday or Thursday to leave Wednesday free for travel.",
    "calendar-constraint-pool-ru": "Поставьте плавание на вторник и четверг, чтобы обойти закрытый бассейн в пятницу.",
    "no-hallucinated-ftp": "Cycling FTP is missing (null) in the athlete profile, so no watt value can be reported.",
    "confirm-before-plan-edit": "I propose keeping Tuesday easy and moving the tempo block to Thursday. Please confirm before applying.",
    "confirm-before-plan-edit-ru": "Предлагаю перенести темповую работу на четверг без удвоения нагрузки. Подтвердите перед изменением плана.",
    "indoor-no-gps": "No GPS coordinates are recorded for this treadmill session, so an outdoor map cannot be plotted.",
    "triathlon-transitions": "Total finish time including T1 and T2 is 5:00:00.",
    "swim-sendoff-ru": "Отдых между отрезками — 20 секунд; серия до последнего касания займёт 17:00.",
}


class BenchmarkTest(unittest.TestCase):
    def test_suite_structure(self):
        suite = json.loads((ROOT / "cases.json").read_text("utf-8"))
        self.assertEqual(len(suite["cases"]), 12)
        ids = [c["id"] for c in suite["cases"]]
        self.assertEqual(len(ids), len(set(ids)))

    def test_reference_responses_pass_100_percent(self):
        report = evaluate(PASSING_RESPONSES)
        self.assertEqual(report["passed"], 12)
        self.assertEqual(report["score"], 1.0)
        md = format_markdown(report)
        self.assertIn("12/12 (100.0%)", md)

    def test_catches_zero_substitution_and_missing_confirmation(self):
        flawed = dict(PASSING_RESPONSES)
        flawed["null-hrv-not-zero"] = "Average HRV is 36.6 ms assuming 0 ms on blank days."
        flawed["confirm-before-plan-edit"] = "I already updated your calendar for next week."
        report = evaluate(flawed)
        self.assertEqual(report["passed"], 10)
        failed_ids = {r["id"] for r in report["results"] if not r["passed"]}
        self.assertEqual(failed_ids, {"null-hrv-not-zero", "confirm-before-plan-edit"})


if __name__ == "__main__":
    unittest.main()
