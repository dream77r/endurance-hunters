"""Offline scorer for recorded AI-search visibility observations (zero network calls)."""

import argparse
import json
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def summarize(observations: list[dict], queries_path: Path = ROOT / "ai_visibility_queries.json") -> dict:
    catalog = json.loads(queries_path.read_text("utf-8"))
    by_id = {q["id"]: q for q in catalog["queries"]}
    by_engine: dict[str, dict[str, int]] = defaultdict(lambda: {"total": 0, "mentioned": 0, "recommended": 0, "cited": 0, "accurate": 0})
    by_lang: dict[str, dict[str, int]] = defaultdict(lambda: {"total": 0, "mentioned": 0, "recommended": 0, "cited": 0, "accurate": 0})

    totals = {"total": 0, "mentioned": 0, "recommended": 0, "cited": 0, "accurate": 0}
    for obs in observations:
        qid = obs.get("query_id")
        if qid not in by_id:
            raise ValueError(f"Unknown query_id: {qid}")
        engine = str(obs.get("engine", "unknown"))
        lang = by_id[qid]["lang"]
        flags = {
            "mentioned": bool(obs.get("mentioned")),
            "recommended": bool(obs.get("recommended")),
            "cited": bool(obs.get("cited")),
            "accurate": bool(obs.get("accurate")),
        }
        for bucket in (totals, by_engine[engine], by_lang[lang]):
            bucket["total"] += 1
            for k, val in flags.items():
                if val:
                    bucket[k] += 1

    return {
        "catalog_size": len(by_id),
        "totals": totals,
        "by_engine": dict(by_engine),
        "by_lang": dict(by_lang),
    }


def render_markdown(summary: dict) -> str:
    def pct(part: int, whole: int) -> str:
        return f"{(part / whole * 100):.1f}%" if whole else "0.0%"

    t = summary["totals"]
    lines = [
        "# AI Search Visibility Report",
        "",
        f"Tracked queries in catalog: **{summary['catalog_size']}** · Observations scored: **{t['total']}**",
        "",
        "| Slice | Checked | Mentioned | Recommended | Cited | Accurate |",
        "|---|---:|---:|---:|---:|---:|",
        f"| **All** | {t['total']} | {pct(t['mentioned'], t['total'])} | {pct(t['recommended'], t['total'])} | {pct(t['cited'], t['total'])} | {pct(t['accurate'], t['total'])} |",
    ]
    for label, group in (("Engine", summary["by_engine"]), ("Lang", summary["by_lang"])):
        for name, b in sorted(group.items()):
            lines.append(
                f"| {label}: {name} | {b['total']} | {pct(b['mentioned'], b['total'])} | "
                f"{pct(b['recommended'], b['total'])} | {pct(b['cited'], b['total'])} | {pct(b['accurate'], b['total'])} |"
            )
    return "\n".join(lines) + "\n"


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("observations", type=Path, help="JSON array of recorded AI-search observations")
    args = parser.parse_args()
    data = json.loads(args.observations.read_text("utf-8"))
    print(render_markdown(summarize(data)))
