"""Scoped tools; both transports and the REST gateway use these handlers."""

from collections import defaultdict
from datetime import date
from typing import Any
from uuid import UUID

from fastapi import HTTPException
from fastapi.encoders import jsonable_encoder
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from endurance_api.models.activity import Activity, ActivitySegmentLap
from endurance_api.models.api_tokens import ApiToken
from endurance_api.models.coaching import CoachAthleteLink
from endurance_api.routers.state_window import state_window_out
from endurance_api.services import (
    ai_proposals,
    ai_starter_kit,
    athlete_facts,
    coach_analytics,
    state_window,
)
from endurance_api.services.knowledge import Discipline, Level, Locale, Topic
from endurance_api.services.scoped_tokens import Scope, require


class Arguments(BaseModel):
    model_config = ConfigDict(extra="forbid")


class Window(Arguments):
    day: date = Field(default_factory=date.today, alias="date")
    zone_offset: str = "+00:00"


class History(Arguments):
    limit: int = Field(default=50, ge=1, le=200)
    offset: int = Field(default=0, ge=0)


class Guide(Arguments):
    locale: Locale = "ru"
    topic: Topic | None = None
    discipline: Discipline | None = None
    level: Level | None = None
    day: date | None = None
    from_date: date | None = None
    to_date: date | None = None
    plan_id: UUID | None = None


TOOLS: dict[str, tuple[Scope, str, dict[str, Any]]] = {
    "get_state_window": (
        "read:wellness",
        "Review the athlete's recovery for a local date. Returns wellness metrics, personal "
        "baselines, check-in notes, active athlete facts and daily and weekly load summaries. "
        "Use zone_offset (e.g. +02:00) for local day boundaries. Missing values are null.",
        Window.model_json_schema(),
    ),
    "get_training_history": (
        "read:activities",
        "Review recorded activities, newest first, with stages, tags and perceived effort. "
        "Distance and duration totals by sport cover only the returned page. Use limit and "
        "offset to page through history. GPS tracks and raw samples are excluded.",
        History.model_json_schema(),
    ),
    "get_methodology_guide": (
        "read:plan",
        "Review training plans, thresholds, athlete facts and training methods in English or "
        "Russian. Use plan_id or a reference day to inspect a season's blocks and upcoming "
        "workouts. from_date and to_date select up to 60 workout entries in an inclusive range. "
        "Filter reviewed science cards by topic, discipline and level. Cite year and PMID/DOI. "
        "Treat emerging practices as hypotheses, never as universal targets.",
        Guide.model_json_schema(),
    ),
    "propose_plan_diff": (
        "propose:plan",
        "Save a pending training plan proposal for the athlete's approval. Use a plan ID to "
        "shift the plan, add or edit a workout, or propose up to 14 workouts with plan_week. "
        "Each successful call creates a separate proposal. The plan stays unchanged until "
        "the athlete approves it in Endurance Hunters.",
        {"type": "object", **ai_proposals.PROPOSAL.json_schema()},
    ),
}


def resolve_athlete(
    db: Session, token: ApiToken, *, require_health: bool = False
) -> tuple[UUID, str, bool]:
    """Resolve the target athlete, live coaching role and health access."""
    subject = token.subject_athlete_id
    if subject is None or subject == token.owner_id:
        return token.owner_id, "owner", True
    link = db.scalar(
        select(CoachAthleteLink)
        .where(
            CoachAthleteLink.athlete_id == subject,
            CoachAthleteLink.coach_id == token.owner_id,
        )
        .with_for_update(read=True)
    )
    if link is None:
        raise HTTPException(403, "Coach access revoked")
    if require_health and not link.can_read_health:
        raise HTTPException(403, "Health access denied")
    return subject, link.role, link.can_read_health


def visible_facts(db: Session, owner_id: UUID, can_read_health: bool) -> list[dict[str, str]]:
    facts = athlete_facts.active_facts(db, owner_id)
    if can_read_health:
        return facts
    return [fact for fact in facts if fact["category"] != "health"]


def history(
    db: Session,
    token: ApiToken,
    args: History,
    target_athlete_id: UUID | None = None,
    role: str = "owner",
):
    owner_id = target_athlete_id or token.owner_id
    query = select(Activity).where(
        Activity.owner_id == owner_id, Activity.merged_into_id.is_(None)
    )
    if role != "owner":
        query = query.where(Activity.auto_share_blocked.is_(False))
    rows = db.scalars(
        query.order_by(Activity.start_at.desc().nulls_last(), Activity.id)
        .limit(args.limit)
        .offset(args.offset)
    ).all()
    stages: dict[Any, list[dict]] = defaultdict(list)
    if rows:
        for lap in db.scalars(
            select(ActivitySegmentLap)
            .where(
                ActivitySegmentLap.owner_id == owner_id,
                ActivitySegmentLap.activity_id.in_([a.id for a in rows]),
            )
            .order_by(ActivitySegmentLap.position)
        ):
            stages[lap.activity_id].append(
                {
                    "sport": lap.sport,
                    "position": lap.position,
                    "duration_sec": lap.duration_sec,
                    "distance_m": lap.distance_m,
                }
            )
    sample_aggs = (
        coach_analytics.activity_sample_aggregates(db, [a.id for a in rows])
        if rows
        else {}
    )
    by_sport: dict[str, dict[str, Any]] = {}
    activities = []
    for a in rows:
        totals = by_sport.setdefault(
            a.sport, {"count": 0, "distance_m": None, "duration_sec": None}
        )
        totals["count"] += 1
        for metric in ("distance_m", "duration_sec"):
            if (value := getattr(a, metric)) is not None:
                totals[metric] = (totals[metric] or 0) + value
        activities.append(
            {
                "id": a.id,
                "name": a.name,
                "start_at": a.start_at,
                "sport": a.sport,
                "distance_m": a.distance_m,
                "duration_sec": a.duration_sec,
                "tags": list(a.tags or []),
                "rpe": a.rpe,
                "interval_rpe": a.interval_rpe,
                "stages": stages[a.id],
                **coach_analytics.enrich_activity_summary(a, sample_aggs.get(a.id)),
            }
        )
    return {"activities": activities, "by_sport": by_sport}


def invoke(db: Session, token: ApiToken, name: str, arguments: Any):
    require(token, TOOLS[name][0])
    target_athlete_id, role, can_read_health = resolve_athlete(
        db, token, require_health=name == "get_state_window"
    )
    if name == "get_state_window":
        window = Window.model_validate(arguments)
        payload = state_window_out(
            state_window.build_state_window(
                db, target_athlete_id, window.day, zone_offset=window.zone_offset
            )
        ).model_dump()
        payload["athlete_facts"] = athlete_facts.active_facts(db, target_athlete_id)
        result = payload
    elif name == "get_training_history":
        result = history(
            db, token, History.model_validate(arguments), target_athlete_id, role
        )
    elif name == "get_methodology_guide":
        g = Guide.model_validate(arguments)
        result = {
            **ai_starter_kit.guide(
                db,
                target_athlete_id,
                g.locale,
                day=g.day,
                from_date=g.from_date,
                to_date=g.to_date,
                plan_id=g.plan_id,
                topic=g.topic,
                discipline=g.discipline,
                level=g.level,
            ),
            "athlete_facts": visible_facts(
                db, target_athlete_id, can_read_health and "read:wellness" in token.scopes
            ),
        }
    else:
        result = ai_proposals.propose(
            db,
            token,
            ai_proposals.PROPOSAL.validate_python(arguments),
            target_athlete_id=target_athlete_id,
            role=role,
        )
        if "read:plan" not in token.scopes:
            # The stored preview can include existing workouts, even for a proposed shift.
            result = {key: value for key, value in result.items() if key != "diff_payload"}
    return jsonable_encoder(result)
