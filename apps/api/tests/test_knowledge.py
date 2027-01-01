import importlib
import json
from datetime import date, timedelta
from pathlib import Path
from uuid import UUID

import pytest
from pydantic import ValidationError
from sqlalchemy.orm import Session
from test_mcp_and_scoped_tokens import call, issue
from test_planning_guardrails import add_workout, make_plan

from endurance_api.services import ai_coach_llm, knowledge, methodology_catalog

ROOT = Path(__file__).resolve().parents[3]


def test_curated_catalog_is_bilingual_and_keeps_public_urls():
    cards = knowledge.load_cards()
    assert len({c.id for c in cards}) >= 20
    assert {c.id for c in cards} >= {
        "seiler_polarized",
        "issurin_block",
        "norwegian_threshold",
        "mujika_taper",
        "concurrent_strength",
    }
    for card in cards:
        for text in (card.title, card.summary, card.apply_when, card.avoid_when):
            assert text.en != text.ru
        assert card.last_reviewed <= date.today()
        assert all(s.year <= card.last_reviewed.year for s in card.sources)
    for result in methodology_catalog.science_catalog("en"):
        urls = result["sources"]
        assert isinstance(urls, list) and all(url.startswith("https://") for url in urls)
    golden = next(c for c in cards if c.id == "norwegian_threshold")
    assert golden.study_type == "practice_school" and golden.evidence_level == "emerging"
    assert set(golden.applies_to.levels) == {"advanced", "elite"}
    assert "2.3–3.0 mmol/L" in golden.summary.en and "not" in golden.summary.en


@pytest.mark.parametrize(
    "field,value",
    [
        ("title", {"ru": "Тема"}),
        ("summary", {"ru": " ", "en": "Title"}),
        ("apply_when", {"en": "Race"}),
        ("avoid_when", {"ru": "Старт"}),
        ("sources", []),
        ("sources", [{"year": 2023}]),
        ("sources", [{"pmid": "invalid", "year": 2023}]),
        ("study_type", "blog"),
        ("evidence_level", "proven"),
        ("last_reviewed", "later"),
        ("applies_to", {"levels": ["advanced"], "disciplines": []}),
    ],
)
def test_invalid_card_rejected(field, value):
    data = knowledge.load_cards()[0].model_dump()
    with pytest.raises(ValidationError):
        knowledge.ScienceCard.model_validate({**data, field: value})


def test_mcp_guide_filters_and_preserves_plan_scope(client, signup):
    _, headers = signup("evidence")
    _, denied = issue(client, headers, ["read:activities"])
    _, auth = issue(client, headers, ["read:plan"])
    assert call(client, denied, "get_methodology_guide", topic="threshold").status_code == 403

    def cards(**filters):
        response = call(client, auth, "get_methodology_guide", locale="en", **filters)
        assert response.status_code == 200, response.text
        return response.json()["result"]["structuredContent"]["methodology"]["science_cards"]

    assert 2 <= len(cards()) <= 3
    assert all(c["evidence_level"] != "emerging" for c in cards())
    advanced = cards(topic="threshold", discipline="running", level="advanced")
    assert {c["id"] for c in advanced} == {"norwegian_threshold", "wearable_threshold"}
    assert all(c["references"][0]["pmid"] for c in advanced)
    assert cards(topic="threshold", discipline="swimming", level="elite") == []
    make_plan(client, headers, experience="beginner_lt_1y")
    assert [c["id"] for c in cards(topic="threshold", level="elite")] == ["wearable_threshold"]


def test_coach_prompt_is_ranked_by_question_and_plan(client, signup, database):
    owner, headers = signup("evidence-prompt")
    plan = make_plan(client, headers, experience="experienced_5y_plus")
    assert add_workout(client, headers, plan["id"], day="2026-12-28", sport="running").is_success
    with Session(database) as db:
        prompt = ai_coach_llm._system_prompt(db, UUID(owner), "ru", None, "Лактат и порог")
        assert "Golden Zone" in prompt and "36900796" in prompt and "emerging" in prompt
        assert 2 <= prompt.count('"study_type"') <= 3
        en = ai_coach_llm._system_prompt(db, UUID(owner), "en", None, "Tapering for my race")
        assert "37163550" in en and "2023" in en and "PMID" in en and "high" in en


def test_multisport_question_overrides_first_workout(client, signup, database):
    owner, headers = signup("evidence-transition")
    today = date.today()
    plan = make_plan(
        client,
        headers,
        start_date=today.isoformat(),
        end_date=(today + timedelta(days=90)).isoformat(),
        experience="experienced_5y_plus",
    )
    for offset, sport in enumerate(("cycling", "running"), 1):
        day = (today + timedelta(days=offset)).isoformat()
        assert add_workout(client, headers, plan["id"], day=day, sport=sport).is_success
    _, auth = issue(client, headers, ["read:plan"])

    def cards(**filters):
        response = call(client, auth, "get_methodology_guide", topic="multisport", **filters)
        assert response.status_code == 200, response.text
        content = response.json()["result"]["structuredContent"]
        assert [w["sport"] for w in content["upcoming"]] == ["cycling", "running"]
        return [c["id"] for c in content["methodology"]["science_cards"]]

    assert cards(discipline="cycling") == []
    questions: dict[knowledge.Locale, str] = {
        "ru": "Как распределить силы на беге после велосипеда в триатлоне?",
        "en": "How do I pace the run after cycling in a triathlon?",
    }
    with Session(database) as db:
        prompts = {
            locale: ai_coach_llm._system_prompt(db, UUID(owner), locale, None, question)
            for locale, question in questions.items()
        }
    assert cards() == ["cycle_run_transition"]
    for prompt in prompts.values():
        assert "cycle_run_transition" in prompt
        assert "cycling_distribution" not in prompt
        assert 2 <= prompt.count('"study_type"') <= 3
        assert "35871903" in prompt

    with Session(database) as db:
        swim_prompt = ai_coach_llm._system_prompt(
            db, UUID(owner), "ru", None, "Как улучшить частоту гребка в плавании?"
        )
        run_prompt = ai_coach_llm._system_prompt(
            db, UUID(owner), "ru", None, "Как улучшить экономичность бега?"
        )
    assert "swim_resistance" in swim_prompt
    assert "running_economy" in run_prompt


@pytest.mark.parametrize("provider", ["pubmed", "openalex"])
def test_fetch_rechecks_sport_and_review_type(provider, monkeypatch):
    monkeypatch.syspath_prepend(str(ROOT / "scripts"))
    fetch = importlib.import_module("fetch_evidence")
    titles = {
        "42834097": "Clinical genetics: systematic literature review and synthesis "
        "without meta-analysis (SWiM)",
        "42949507": "Frailty in old age: A systematic literature review and Synthesis "
        "Without Meta-analysis (SWiM)",
        "42961777": 'Manuscript Clarification for: "Endurance athletes: a meta-analysis."',
        "43206278": "Long-term efficacy of turbinoplasty techniques: A SWIM systematic review",
        "101": "Catalyst sustainability pathways: A PRISMA-SWiM systematic review",
        "102": "Swimmers: systematic literature review and synthesis without meta-analysis",
        "103": "Data and code for: Endurance training: a systematic review and meta-analysis",
        "104": "Injury in runners: A systematic review and meta-analysis",
        "105": "Cross-country skiing: consensus statement",
        "106": "Cyclists: systematic review without a meta-analysis",
    }
    start, end = date(2026, 7, 1), date(2026, 12, 25)
    if provider == "pubmed":
        records = {
            uid: {"title": title, "pubdate": "2026 Oct", "pubtype": ["Journal Article"]}
            for uid, title in titles.items()
        }
        records["106"]["pubtype"] = ["Systematic Review", "Meta-Analysis"]
        papers = fetch.parse_pubmed({"result": {"uids": list(titles), **records}}, start, end)
    else:
        works = [
            {"title": title, "publication_date": "2026-10-01", "ids": {"pmid": uid}}
            for uid, title in titles.items()
        ]
        papers = fetch.parse_openalex({"results": works}, start, end)
    assert {p["pmid"]: p["study_type"] for p in papers} == {
        "102": "systematic_review",
        "104": "meta_analysis",
        "105": "consensus",
        "106": "systematic_review",
    }


def test_fetch_parsers_and_review_boundary(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(ROOT / "scripts"))
    fetch = importlib.import_module("fetch_evidence")

    start = fetch.months_before(date(2024, 8, 31), 6)
    assert start == date(2024, 2, 29)
    end = date(2024, 8, 31)
    papers = fetch.parse_pubmed(
        {
            "result": {
                "uids": ["12", "13"],
                "12": {
                    "title": "Training in runners",
                    "pubdate": "2024 Mar",
                    "pubtype": ["Meta-Analysis"],
                    "articleids": [{"idtype": "doi", "value": "10.1234/ABC"}],
                },
                "13": {
                    "title": "Older runners",
                    "pubdate": "2023 Dec",
                    "pubtype": ["Systematic Review"],
                },
            }
        },
        start,
        end,
    )
    assert len(papers) == 1 and papers[0]["study_type"] == "meta_analysis"
    works = fetch.parse_openalex(
        {
            "results": [
                {
                    "title": "Endurance training: systematic review",
                    "doi": "https://doi.org/10.1234/abc",
                    "publication_date": "2024-03-01",
                },
                {
                    "title": "Endurance athletes: consensus statement",
                    "publication_date": "2024-04-01",
                    "ids": {"pmid": "https://pubmed.ncbi.nlm.nih.gov/42/"},
                },
                {
                    "title": "Triathlon: narrative review",
                    "type": "review",
                    "publication_date": "2024-05-01",
                    "doi": "10.1234/no",
                },
                {
                    "title": "Triathlon: systematic review",
                    "doi": "10.1234/future",
                    "publication_date": "2024-09-01",
                },
                {
                    "title": "Analysis Dataset and R/JAGS Code for "
                    '"Endurance Exercise: A Systematic Review and Meta-Analysis"',
                    "type": "review",
                    "doi": "https://doi.org/10.5281/zenodo.22054025",
                    "publication_date": "2024-05-01",
                    "primary_location": {"raw_type": "Dataset"},
                },
                {
                    "title": "Endurance Exercise: A Systematic Review and Meta-analysis",
                    "type": "review",
                    "doi": "https://doi.org/10.5281/zenodo.25241063",
                    "publication_date": "2024-05-02",
                    "primary_location": {"raw_type": "Dataset"},
                },
            ]
        },
        start,
        end,
    )
    assert [w["study_type"] for w in works] == ["systematic_review", "consensus"]
    before = knowledge.load_cards()
    output = fetch.write_digest(tmp_path, papers + works, start, end)
    digest = json.loads(output.read_text())
    assert digest["status"] == "pending_review"
    assert [r["pmid"] for r in digest["papers"]] == ["12", "42"]
    knowledge.load_cards.cache_clear()
    assert knowledge.load_cards() == before


def test_keyword_ranking_and_sport_aliases():
    assert knowledge.first_discipline(["other", "bike", "swim"]) == "cycling"
    examples: list[tuple[knowledge.Locale, str, str]] = [
        ("ru", "Как строить сезон на лыжах?", "ski_strength"),
        ("en", "Does HRV help?", "hrv_guidance"),
    ]
    for locale, question, first in examples:
        hits = knowledge.search_knowledge(
            locale, level="advanced", discipline="nordic_ski", question=question
        )
        assert 2 <= len(hits) <= 3 and hits[0]["id"] == first
        assert all("nordic_ski" in h["applies_to"]["disciplines"] for h in hits)
    hits = knowledge.search_knowledge(
        "en", level="beginner", question="Bakken Golden Zone", discipline="running"
    )
    assert all(h["study_type"] != "practice_school" for h in hits)


def test_partial_failure_is_visible_and_never_publishes(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(ROOT / "scripts"))
    fetch = importlib.import_module("fetch_evidence")

    def request_json(url, **params):
        if url.startswith(fetch.PUBMED):
            raise TimeoutError
        assert url == fetch.OPENALEX
        return {"results": []}

    monkeypatch.setattr(fetch, "INBOX", tmp_path / "inbox")
    monkeypatch.setattr(fetch, "request_json", request_json)
    monkeypatch.setattr("sys.argv", ["fetch_evidence.py"])
    assert fetch.main() == 1
    digest = json.loads(next((tmp_path / "inbox").glob("*.json")).read_text())
    assert digest["failed_providers"] == ["pubmed"] and digest["status"] == "pending_review"
    assert not (tmp_path / "cards").exists()


def test_fetch_deduplicates_cards_state_and_prior_digests(tmp_path, monkeypatch):
    monkeypatch.syspath_prepend(str(ROOT / "scripts"))
    fetch = importlib.import_module("fetch_evidence")

    card_ids = fetch.load_card_ids(ROOT / "knowledge/cards")
    assert "pmid:38717713" in card_ids
    assert "doi:10.1007/s40279-024-02034-z" in card_ids

    inbox = tmp_path / "inbox"
    seen_windows: list[tuple[date, date]] = []

    def make_providers(pubmed_items: list[dict], openalex_items: list[dict]):
        def fake_pubmed(start: date, end: date, limit: int) -> list[dict]:
            seen_windows.append((start, end))
            return pubmed_items

        def fake_openalex(start: date, end: date, limit: int) -> list[dict]:
            return openalex_items

        return fake_pubmed, fake_openalex

    paper_in_card_pmid = {
        "provider": "pubmed",
        "title": "Polarized training in runners: a meta-analysis",
        "published": "2026 Nov",
        "study_type": "meta_analysis",
        "pmid": "38717713",
        "doi": "10.9999/alias-for-existing",
    }
    paper_in_card_doi = {
        "provider": "openalex",
        "title": "Tapering in runners: a meta-analysis",
        "published": "2026-11-10",
        "study_type": "meta_analysis",
        "pmid": None,
        "doi": "https://doi.org/10.1371/JOURNAL.PONE.0282838",
    }
    new_a = {
        "provider": "pubmed",
        "title": "Runners and heat: a systematic review",
        "published": "2026 Nov",
        "study_type": "systematic_review",
        "pmid": "990001",
        "doi": "10.9999/new-a",
    }
    new_b = {
        "provider": "openalex",
        "title": "Cyclists and nutrition: consensus statement",
        "published": "2026-11-15",
        "study_type": "consensus",
        "pmid": None,
        "doi": "10.9999/new-b",
    }
    new_c = {
        "provider": "pubmed",
        "title": "Swimmers and tapering: a meta-analysis",
        "published": "2026 Dec",
        "study_type": "meta_analysis",
        "pmid": "990003",
        "doi": "10.9999/new-c",
    }

    monkeypatch.setattr(fetch, "INBOX", inbox)
    monkeypatch.setattr(fetch, "CARDS", ROOT / "knowledge/cards")

    pm1, oa1 = make_providers([paper_in_card_pmid, new_a], [paper_in_card_doi, new_b])
    monkeypatch.setattr(fetch, "pubmed", pm1)
    monkeypatch.setattr(fetch, "openalex", oa1)
    monkeypatch.setattr("sys.argv", ["fetch_evidence.py", "--months", "3"])
    assert fetch.main() == 0
    assert seen_windows[0][0] == fetch.months_before(seen_windows[0][1], 3)

    digests = list(inbox.glob("*.json"))
    assert len(digests) == 1
    first = json.loads(digests[0].read_text())
    assert first["skipped_known"] == 2
    assert [(p["pmid"], p["doi"]) for p in first["papers"]] == [
        ("990001", "10.9999/new-a"),
        (None, "10.9999/new-b"),
    ]
    state_file = inbox / "state" / "seen.json"
    assert state_file.is_file()
    state = json.loads(state_file.read_text())
    assert "990001" in state["pmids"] and "10.9999/new-b" in state["dois"]

    # Remove reviewed digest; seen.json must still prevent re-queuing A and B.
    digests[0].unlink()
    pm2, oa2 = make_providers(
        [{**new_a, "doi": None}, new_c],
        [{**new_b, "doi": "HTTPS://DOI.ORG/10.9999/NEW-B"}],
    )
    monkeypatch.setattr(fetch, "pubmed", pm2)
    monkeypatch.setattr(fetch, "openalex", oa2)
    monkeypatch.setattr("sys.argv", ["fetch_evidence.py"])
    assert fetch.main() == 0
    second = json.loads(next(inbox.glob("*.json")).read_text())
    assert second["skipped_known"] == 2
    assert [p["pmid"] for p in second["papers"]] == ["990003"]

    # Transitive dedup: known PMID teaches its DOI within the same run.
    transitive = fetch.write_digest(
        tmp_path / "transitive",
        [
            {"provider": "pubmed", "pmid": "777", "doi": "10.9999/trans"},
            {"provider": "openalex", "pmid": None, "doi": "10.9999/trans"},
        ],
        date(2026, 9, 1),
        date(2026, 12, 1),
        known_ids={"pmid:777"},
    )
    trans_digest = json.loads(transitive.read_text())
    assert trans_digest["papers"] == [] and trans_digest["skipped_known"] == 2

    # --no-dedup bypasses known IDs and leaves state/seen.json untouched.
    before_state = state_file.read_text()
    pm3, oa3 = make_providers([new_a], [])
    monkeypatch.setattr(fetch, "pubmed", pm3)
    monkeypatch.setattr(fetch, "openalex", oa3)
    monkeypatch.setattr("sys.argv", ["fetch_evidence.py", "--no-dedup"])
    assert fetch.main() == 0
    assert state_file.read_text() == before_state


def test_monthly_evidence_workflow_is_read_only_and_bounded():
    workflow = ROOT / "knowledge/inbox/evidence-digest.yml"
    assert workflow.is_file()
    text = workflow.read_text(encoding="utf-8")
    assert 'cron: "0 6 1 * *"' in text
    assert "workflow_dispatch:" in text
    assert "contents: read" in text
    assert "scripts/fetch_evidence.py" in text
    assert "knowledge/inbox/state/seen.json" in text
    assert "contents: write" not in text
    assert "git push" not in text


def test_jan_2027_curated_cards_retrieval_and_boundaries():
    cards = {card.id: card for card in knowledge.load_cards()}
    assert len(cards) >= 25
    expected_new = {
        "world_class_consensus",
        "readiness_monitoring",
        "ultramarathon_sleep",
        "concurrent_strength_women",
        "swim_hr_monitoring",
    }
    assert expected_new <= set(cards)

    consensus = cards["world_class_consensus"]
    assert consensus.study_type == "consensus"
    assert set(consensus.applies_to.levels) == {"advanced", "elite"}
    assert consensus.sources[0].pmid == "43254014"

    # Beginners never receive the world-class consensus card.
    beginner_hits = knowledge.search_knowledge(
        "en", level="beginner", discipline="running", question="world-class consensus volume"
    )
    assert all(h["id"] != "world_class_consensus" for h in beginner_hits)

    # Experienced athletes get it for consensus/world-class questions.
    adv_hits = knowledge.search_knowledge(
        "ru", level="advanced", discipline="running", question="Консенсус по объёмам элитных"
    )
    assert adv_hits[0]["id"] == "world_class_consensus"

    # Readiness monitoring surfaces on readiness queries without displacing HRV guidance.
    readiness_hits = knowledge.search_knowledge(
        "en", level="intermediate", discipline="running", question="How to assess morning readiness"
    )
    assert readiness_hits[0]["id"] == "readiness_monitoring"

    # Ultramarathon sleep card targets running ultra queries.
    ultra_hits = knowledge.search_knowledge(
        "ru", level="intermediate", discipline="running", question="Как спать перед ультрамарафоном"
    )
    assert ultra_hits[0]["id"] == "ultramarathon_sleep"

    # Women's concurrent strength card uses DOI-only verified source.
    women_hits = knowledge.search_knowledge(
        "en", level="intermediate", discipline="running", question="Strength training for women"
    )
    assert women_hits[0]["id"] == "concurrent_strength_women"
    assert women_hits[0]["sources"] == ["https://doi.org/10.3390/life16122054"]

    # Swim HR card is emerging and restricted to swimming/multisport intermediate+.
    swim_hits = knowledge.search_knowledge(
        "ru",
        level="intermediate",
        discipline="swimming",
        question="Как использовать пульс в плавании",
    )
    assert swim_hits[0]["id"] == "swim_hr_monitoring"
    run_hr_hits = knowledge.search_knowledge(
        "ru", level="intermediate", discipline="running", question="Какой пульс держать на беге"
    )
    assert all(h["id"] != "swim_hr_monitoring" for h in run_hr_hits)
