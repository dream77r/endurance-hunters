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
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
CARDS = ROOT / "knowledge/cards"
INBOX = ROOT / "knowledge/inbox"
STATE_FILENAME = "seen.json"
USER_AGENT = (
    "endurance-hunters-evidence-fetcher/1.0 (+https://github.com/dream77r/endurance-hunters)"
)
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


def normalize_doi(value: str | None) -> str | None:
    if not value or not isinstance(value, str):
        return None
    doi = value.strip().lower()
    for prefix in (
        "https://doi.org/",
        "http://doi.org/",
        "https://dx.doi.org/",
        "http://dx.doi.org/",
        "doi:",
    ):
        if doi.startswith(prefix):
            doi = doi.removeprefix(prefix).strip()
            break
    return doi if re.fullmatch(r"10\.\d{4,9}/\S+", doi) else None


def normalize_pmid(value: str | int | None) -> str | None:
    if value is None:
        return None
    raw = str(value).strip().rstrip("/").split("/")[-1]
    if raw.lower().startswith("pmid:"):
        raw = raw[5:].strip()
    return raw if re.fullmatch(r"[1-9][0-9]{0,8}", raw) else None


def identifier_keys(pmid: str | int | None, doi: str | None) -> set[str]:
    keys: set[str] = set()
    norm_pmid = normalize_pmid(pmid)
    norm_doi = normalize_doi(doi)
    if norm_pmid:
        keys.add(f"pmid:{norm_pmid}")
    if norm_doi:
        keys.add(f"doi:{norm_doi}")
    return keys


def default_state_path(inbox: Path) -> Path:
    return inbox / "state" / STATE_FILENAME


def load_card_ids(cards_dir: Path) -> set[str]:
    known: set[str] = set()
    if not cards_dir.is_dir():
        return known
    for path in sorted(cards_dir.glob("*.json")):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        for source in data.get("sources") or ():
            if isinstance(source, dict):
                known.update(identifier_keys(source.get("pmid"), source.get("doi")))
    return known


def load_state_ids(state_path: Path) -> set[str]:
    if not state_path.is_file():
        return set()
    try:
        data = json.loads(state_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError):
        return set()
    known: set[str] = set()
    for pmid in data.get("pmids") or ():
        known.update(identifier_keys(pmid, None))
    for doi in data.get("dois") or ():
        known.update(identifier_keys(None, doi))
    return known


def load_inbox_ids(inbox_dir: Path) -> set[str]:
    known: set[str] = set()
    if not inbox_dir.is_dir():
        return known
    for path in sorted(inbox_dir.glob("*.json")):
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            continue
        for record in data.get("papers") or ():
            if isinstance(record, dict):
                known.update(identifier_keys(record.get("pmid"), record.get("doi")))
    return known


def load_known_ids(
    cards_dir: Path, inbox_dir: Path, state_path: Path | None = None
) -> set[str]:
    known = load_card_ids(cards_dir)
    known.update(load_inbox_ids(inbox_dir))
    resolved_state = state_path or default_state_path(inbox_dir)
    known.update(load_state_ids(resolved_state))
    return known


def save_state_ids(state_path: Path, seen_keys: set[str]) -> Path:
    pmids = sorted(k.removeprefix("pmid:") for k in seen_keys if k.startswith("pmid:"))
    dois = sorted(k.removeprefix("doi:") for k in seen_keys if k.startswith("doi:"))
    payload = {
        "updated_at": datetime.now(UTC).isoformat(),
        "pmids": pmids,
        "dois": dois,
    }
    state_path.parent.mkdir(parents=True, exist_ok=True)
    tmp = state_path.with_suffix(".tmp")
    tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    tmp.replace(state_path)
    return state_path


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
    norm_doi = normalize_doi(doi)
    norm_pmid = normalize_pmid(pmid)
    if not norm_pmid and not norm_doi:
        return None
    return dict(
        provider=provider,
        title=title,
        published=published,
        study_type=kind,
        pmid=norm_pmid,
        doi=norm_doi,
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
    req = Request(url + "?" + urlencode(params), headers={"User-Agent": USER_AGENT})
    with urlopen(req, timeout=30) as response:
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


def write_digest(
    inbox: Path,
    papers: list[dict],
    start: date,
    end: date,
    errors=(),
    *,
    known_ids: set[str] | None = None,
    state_path: Path | None = None,
) -> Path:
    known = set(known_ids or ())
    seen_in_run: set[str] = set()
    unique = []
    skipped_known = 0
    discovered_keys: set[str] = set()
    for record in papers:
        identifiers = identifier_keys(record.get("pmid"), record.get("doi"))
        if not identifiers:
            continue
        if not identifiers.isdisjoint(known):
            skipped_known += 1
            known.update(identifiers)
            discovered_keys.update(identifiers)
            continue
        if identifiers.isdisjoint(seen_in_run):
            unique.append(record)
        seen_in_run.update(identifiers)
        discovered_keys.update(identifiers)
    digest = dict(
        status="pending_review",
        start=str(start),
        end=str(end),
        failed_providers=list(errors),
        skipped_known=skipped_known,
        papers=unique,
    )
    inbox.mkdir(parents=True, exist_ok=True)
    path = inbox / f"{datetime.now(UTC):%Y%m%dT%H%M%S%fZ}.json"
    with path.open("x", encoding="utf-8") as stream:
        json.dump(digest, stream, ensure_ascii=False, indent=2)
        stream.write("\n")
    if state_path is not None:
        persisted = load_state_ids(state_path)
        persisted.update(discovered_keys)
        save_state_ids(state_path, persisted)
    return path


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--months", type=int, choices=range(1, 13), default=3)
    parser.add_argument("--limit", type=int, default=50, help="1–100 per provider")
    parser.add_argument("--cards-dir", type=Path, default=CARDS)
    parser.add_argument("--inbox-dir", type=Path, default=INBOX)
    parser.add_argument("--state", type=Path, default=None)
    parser.add_argument(
        "--no-dedup",
        action="store_true",
        help="Ignore previously seen PMID/DOI state and existing cards",
    )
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
        state_path = args.state or default_state_path(args.inbox_dir)
        known_ids = (
            set() if args.no_dedup else load_known_ids(args.cards_dir, args.inbox_dir, state_path)
        )
        output = write_digest(
            args.inbox_dir,
            papers,
            start,
            end,
            errors,
            known_ids=known_ids,
            state_path=None if args.no_dedup else state_path,
        )
        print(output)
    return int(bool(errors))


if __name__ == "__main__":
    raise SystemExit(main())
