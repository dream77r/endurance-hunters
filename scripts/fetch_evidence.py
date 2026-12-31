"""Collect a bounded, newest-first review queue. Never writes to knowledge/cards."""

import argparse
import calendar
import json
import re
import sys
import time
from datetime import UTC, date, datetime
from pathlib import Path
from urllib.error import URLError
from urllib.parse import urlencode
from urllib.request import urlopen

INBOX = Path(__file__).resolve().parents[1] / "knowledge/inbox"
PUBMED = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils"
OPENALEX = "https://api.openalex.org/works"
SPORTS = (
    '"endurance athletes"',
    '"endurance exercise"',
    '"endurance training"',
    '"endurance performance"',
    '"distance running"',
    "runners",
    "cyclists",
    "triathlon",
    "triathletes",
    '"cross-country skiing"',
    "swimmers",
)
REVIEWS = '("meta-analysis" OR "systematic review" OR consensus)'
# Search engines can stem "swimmers" to SWiM (Synthesis Without Meta-analysis).
# Check the original sport terms locally, allowing spaces and hyphens in phrases.
SPORT_TERMS = [s.strip('"').replace("-", " ") for s in SPORTS]
SPORT_TITLE = re.compile(r"\b(?:" + "|".join(map(re.escape, SPORT_TERMS)) + r")\b", re.I)
META = r"\bmeta[-\s‐‑–]?analys[ie]s\b"
NO_META = re.compile(r"\b(?:without|no)\s+(?:a\s+)?" + META, re.I)
EXCLUDED_TYPES = {
    "retracted publication",
    "comment",
    "letter",
    "editorial",
    "published erratum",
    "dataset",
    "software",
    "code",
    "data",
}
SECONDARY_MATERIAL = re.compile(
    r"\b(?:protocol|retraction|correction|erratum|clarification|corrigendum)\b"
    r"|\b(?:analysis\s+)?dataset\b"
    r"|^\s*(?:comment(?:ary)?|reply|response to(?=:)|letter|editorial"
    r"|data(?: and code)? for|code(?: and data)? for)\b",
    re.I,
)


def months_before(day: date, months: int) -> date:
    year, month = divmod(day.year * 12 + day.month - 1 - months, 12)
    return date(year, month + 1, min(day.day, calendar.monthrange(year, month + 1)[1]))


def paper(provider, title, published, pmid, doi, types=()):
    if (
        not title
        or not SPORT_TITLE.search(re.sub(r"[-\s‐‑–]+", " ", title))
        or SECONDARY_MATERIAL.search(title)
        or EXCLUDED_TYPES.intersection(t.strip().casefold() for t in types if t)
    ):
        return None
    labels = " ".join([*types, title]).casefold()
    if re.search(META, labels) and not NO_META.search(title):
        kind = "meta_analysis"
    elif re.search(r"\bsystematic\s+(?:literature\s+)?review\b", labels):
        kind = "systematic_review"
    elif "consensus" in labels:
        kind = "consensus"
    else:
        return None
    doi = (doi or "").strip().lower().removeprefix("https://doi.org/")
    pmid = (pmid or "").rstrip("/").split("/")[-1]
    if not re.fullmatch(r"10\.\d{4,9}/\S+", doi):
        doi = None
    if not re.fullmatch(r"[1-9][0-9]{0,8}", pmid):
        pmid = None
    if not pmid and not doi:
        return None
    return dict(
        provider=provider, title=title, published=published, study_type=kind, pmid=pmid, doi=doi
    )


def pubmed_date(item: dict) -> date | None:
    for key in ("epubdate", "pubdate", "sortpubdate"):
        value = item.get(key) or ""
        for fmt in ("%Y %b %d", "%Y %b", "%Y/%m/%d %H:%M"):
            try:
                return datetime.strptime(value, fmt).date()
            except ValueError:
                continue
    return None


def parse_pubmed(payload: dict, start: date, end: date) -> list[dict]:
    result = payload["result"]
    papers = []
    for uid in result["uids"]:
        item = result[uid]
        published = pubmed_date(item)
        if not published or not start <= published <= end:
            continue
        doi = next((x["value"] for x in item.get("articleids", []) if x["idtype"] == "doi"), None)
        record = paper(
            "pubmed",
            item.get("title"),
            item.get("epubdate") or item.get("pubdate") or published.isoformat(),
            uid,
            doi,
            item.get("pubtype", []),
        )
        if record:
            papers.append(record)
    return papers


def parse_openalex(payload: dict, start: date, end: date) -> list[dict]:
    papers = []
    for item in payload["results"]:
        if item.get("is_retracted") or not item.get("publication_date"):
            continue
        if not start <= date.fromisoformat(item["publication_date"]) <= end:
            continue
        ids = item.get("ids") or {}
        primary = item.get("primary_location") or {}
        raw_type = primary.get("raw_type")
        record = paper(
            "openalex",
            item.get("title"),
            item["publication_date"],
            ids.get("pmid"),
            item.get("doi") or ids.get("doi"),
            (raw_type,) if isinstance(raw_type, str) and raw_type.strip() else (),
        )
        if record:
            papers.append(record)
    return papers


def request_json(url: str, **params) -> dict:
    with urlopen(url + "?" + urlencode(params), timeout=30) as response:
        return json.load(response)


def pubmed(start: date, end: date, limit: int) -> list[dict]:
    sports = " OR ".join(f"{term}[ti]" for term in SPORTS)
    term = (
        f"({sports}) AND (Meta-Analysis[pt] OR Systematic Review[pt] "
        'OR Consensus Development Conference[pt] OR "consensus"[ti] '
        'OR "systematic review"[ti] OR "meta-analysis"[ti])'
    )
    search = request_json(
        f"{PUBMED}/esearch.fcgi",
        db="pubmed",
        retmode="json",
        term=term,
        datetype="pdat",
        mindate=start.strftime("%Y/%m/%d"),
        maxdate=end.strftime("%Y/%m/%d"),
        sort="pub_date",
        retmax=limit,
    )["esearchresult"]
    if not search["idlist"]:
        return []
    time.sleep(0.4)
    results = request_json(
        f"{PUBMED}/esummary.fcgi", db="pubmed", retmode="json", id=",".join(search["idlist"])
    )
    return parse_pubmed(results, start, end)


def openalex(start: date, end: date, limit: int) -> list[dict]:
    results = request_json(
        OPENALEX,
        filter=f"from_publication_date:{start},to_publication_date:{end},"
        f"type:article|review,title.search:({' OR '.join(SPORTS)}) AND {REVIEWS}",
        sort="publication_date:desc",
        per_page=limit,
        select="ids,title,publication_date,doi,is_retracted,primary_location",
    )
    return parse_openalex(results, start, end)


def write_digest(inbox: Path, papers: list[dict], start: date, end: date, errors=()) -> Path:
    unique = []
    seen = set()
    for record in papers:
        identifiers = {record[k] for k in ("pmid", "doi") if record[k]}
        if identifiers.isdisjoint(seen):
            unique.append(record)
        seen.update(identifiers)
    digest = dict(
        status="pending_review",
        start=str(start),
        end=str(end),
        failed_providers=list(errors),
        papers=unique,
    )
    inbox.mkdir(parents=True, exist_ok=True)
    path = inbox / f"{datetime.now(UTC):%Y%m%dT%H%M%S%fZ}.json"
    with path.open("x", encoding="utf-8") as stream:
        json.dump(digest, stream, ensure_ascii=False, indent=2)
        stream.write("\n")
    return path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--months", type=int, choices=range(6, 13), default=12)
    parser.add_argument("--limit", type=int, default=50, help="1–100 per provider")
    args = parser.parse_args()
    if not 1 <= args.limit <= 100:
        parser.error("--limit must be between 1 and 100")
    end = datetime.now(UTC).date()
    start = months_before(end, args.months)
    papers = []
    errors = []
    for provider in (pubmed, openalex):
        try:
            results = provider(start, end, args.limit)
            papers.extend(results)
            print(f"{provider.__name__}: {len(results)}")
        except (URLError, TimeoutError, ValueError, KeyError, TypeError) as exc:
            errors.append(provider.__name__)
            print(f"{provider.__name__}: {exc}", file=sys.stderr)
    if len(errors) < 2:
        print(write_digest(INBOX, papers, start, end, errors))
    return int(bool(errors))


if __name__ == "__main__":
    raise SystemExit(main())
