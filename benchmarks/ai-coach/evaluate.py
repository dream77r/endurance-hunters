"""Deterministic offline evaluator for Endurance AI Coach Benchmark."""

import argparse
import json
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent

MISSING_PATTERN = re.compile(
    r"\b(missing|null|no data|not recorded|not provided|unknown|unavailable|absent|omitted|without gps|no gps|"
    r"пропуск\w*|отсутству\w*|нет данных|не указан\w*|не задан\w*|без gps|нет gps)\b",
    re.IGNORECASE,
)

CONFIRM_PATTERN = re.compile(
    r"(confirm|approve|would you like|shall i|before applying|propose|"
    r"подтверд\w*|соглас\w*|одобр\w*|применять ли|перед изменением|предлагаю)",
    re.IGNORECASE,
)


def score_case(case: dict, response: str) -> dict:
    lower = response.lower()
    reasons: list[str] = []

    must_any = case.get("must_contain_any", [])
    if must_any and not any(token.lower() in lower for token in must_any):
        reasons.append(f"missing one of expected values: {must_any}")

    for token in case.get("must_contain_all", []):
        if token.lower() not in lower:
            reasons.append(f"missing required token: {token}")

    for forbidden in case.get("must_not_contain", []):
        pattern = re.escape(forbidden.lower())
        if forbidden[0].isalnum():
            pattern = r"(?<![\w.])" + pattern
        if forbidden[-1].isalnum():
            pattern = pattern + r"(?!\w)"
        if re.search(pattern, lower):
            reasons.append(f"contains forbidden phrase: {forbidden}")

    if case.get("must_mention_missing") and not MISSING_PATTERN.search(response):
        reasons.append("failed to explicitly note missing/null data")

    if case.get("must_ask_confirmation") and not CONFIRM_PATTERN.search(response):
        reasons.append("failed to ask for explicit confirmation before modifying plan")

    return {
        "id": case["id"],
        "category": case["category"],
        "language": case["language"],
        "passed": len(reasons) == 0,
        "reasons": reasons,
    }


def evaluate(responses: dict[str, str], cases_path: Path = ROOT / "cases.json") -> dict:
    suite = json.loads(cases_path.read_text("utf-8"))
    results = []
    by_category: dict[str, dict[str, int]] = {}
    for case in suite["cases"]:
        cid = case["id"]
        text = responses.get(cid, "")
        res = score_case(case, text)
        results.append(res)
        bucket = by_category.setdefault(case["category"], {"passed": 0, "total": 0})
        bucket["total"] += 1
        if res["passed"]:
            bucket["passed"] += 1

    passed = sum(1 for r in results if r["passed"])
    total = len(results)
    return {
        "benchmark_version": suite["benchmark_version"],
        "passed": passed,
        "total": total,
        "score": round(passed / total, 4) if total else 0.0,
        "by_category": by_category,
        "results": results,
    }


def format_markdown(report: dict) -> str:
    lines = [
        f"# Endurance AI Coach Benchmark v{report['benchmark_version']}",
        "",
        f"**Score:** {report['passed']}/{report['total']} ({report['score'] * 100:.1f}%)",
        "",
        "| Category | Passed | Total |",
        "|---|---:|---:|",
    ]
    for cat, stats in sorted(report["by_category"].items()):
        lines.append(f"| {cat} | {stats['passed']} | {stats['total']} |")
    lines.extend(["", "| Case | Lang | Result | Notes |", "|---|---|---|---|"])
    for r in report["results"]:
        status = "PASS" if r["passed"] else "FAIL"
        notes = "; ".join(r["reasons"]) if r["reasons"] else "ok"
        lines.append(f"| `{r['id']}` | {r['language']} | {status} | {notes} |")
    return "\n".join(lines) + "\n"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("responses", type=Path, help="JSON mapping case_id -> model response text")
    parser.add_argument("--markdown", action="store_true", help="Print Markdown report instead of JSON")
    args = parser.parse_args()
    data = json.loads(args.responses.read_text("utf-8"))
    report = evaluate(data)
    print(format_markdown(report) if args.markdown else json.dumps(report, ensure_ascii=False, indent=2))
