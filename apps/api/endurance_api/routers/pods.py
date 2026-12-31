"""Training Pods HTTP surface: calm 2-6 athlete plan-adherence accountability.

Pods never expose health signals (sleep, HRV, RHR, stress), GPS tracks, emails,
or raw pace/power vanity metrics. Only each member's daily plan adherence status
(with rest days counted as healthy discipline) and short support notes are shared.
"""

from __future__ import annotations

import secrets
from collections import Counter
from datetime import date, datetime, timedelta
from typing import Annotated, Literal
from uuid import UUID
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from fastapi import APIRouter, HTTPException, Query, Response
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select, text
from sqlalchemy.orm import Session

from endurance_api.core.db import DB
from endurance_api.core.security import Actor
from endurance_api.models.pods import TrainingPod, TrainingPodMember, TrainingPodNote
from endurance_api.services.ingestion import eligible_for_groups
from endurance_api.services.workout_matching import (
    activity_query,
    completed_ids,
    load_choices,
    plan_query,
)

router = APIRouter()

DayStatus = Literal[
    "completed_plan",
    "rest_day",
    "planned_pending",
    "missed",
    "extra_session",
]

_INVITE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"


def _lock(db: Session, key: str) -> None:
    db.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:key, 0))"),
        {"key": key},
    )


def _new_invite_code() -> str:
    return "".join(secrets.choice(_INVITE_ALPHABET) for _ in range(8))


def _check_timezone(value: str) -> str:
    try:
        ZoneInfo(value)
    except (ZoneInfoNotFoundError, ValueError) as exc:
        raise ValueError("unknown timezone") from exc
    return value


class PodCreateIn(BaseModel):
    name: str = Field(min_length=1, max_length=80)
    goal_label: str = Field(min_length=1, max_length=120)
    target_race_date: date | None = None
    timezone: str = Field(default="UTC", min_length=1, max_length=64)
    max_members: int = Field(default=6, ge=2, le=6)
    display_name: str = Field(min_length=1, max_length=40)

    @field_validator("timezone")
    @classmethod
    def _known_tz(cls, value: str) -> str:
        return _check_timezone(value)


class PodJoinIn(BaseModel):
    invite_code: str = Field(min_length=6, max_length=24)
    display_name: str = Field(min_length=1, max_length=40)


class PodNoteIn(BaseModel):
    local_date: date
    body: str = Field(min_length=1, max_length=280)


class PodOut(BaseModel):
    id: UUID
    invite_code: str
    name: str
    goal_label: str
    target_race_date: date | None
    timezone: str
    max_members: int
    members_count: int
    role: str


class PodDayCell(BaseModel):
    date: date
    status: DayStatus


class PodMemberStatus(BaseModel):
    member_id: UUID
    display_name: str
    role: str
    is_self: bool
    today_status: DayStatus
    today_planned_count: int
    today_completed_count: int
    adherence_7d_pct: float | None
    week_days: list[PodDayCell]


class PodNoteOut(BaseModel):
    id: UUID
    author_id: UUID
    display_name: str
    local_date: date
    body: str
    created_at: datetime


class PodBoardOut(BaseModel):
    pod: PodOut
    date: date
    members: list[PodMemberStatus]
    notes: list[PodNoteOut]


def _pod_out(db: Session, pod: TrainingPod, role: str) -> PodOut:
    count = int(
        db.scalar(
            select(func.count(TrainingPodMember.id)).where(TrainingPodMember.pod_id == pod.id)
        )
        or 0
    )
    return PodOut(
        id=pod.id,
        invite_code=pod.invite_code,
        name=pod.name,
        goal_label=pod.goal_label,
        target_race_date=pod.target_race_date,
        timezone=pod.timezone,
        max_members=pod.max_members,
        members_count=count,
        role=role,
    )


def _membership(db: Session, pod_id: UUID, actor: UUID) -> tuple[TrainingPod, TrainingPodMember]:
    row = db.execute(
        select(TrainingPod, TrainingPodMember)
        .join(TrainingPodMember, TrainingPodMember.pod_id == TrainingPod.id)
        .where(TrainingPod.id == pod_id, TrainingPodMember.member_id == actor)
    ).first()
    if row is None:
        raise HTTPException(status_code=404, detail="Pod not found")
    return row[0], row[1]


def _member_board_row(
    db: Session,
    member: TrainingPodMember,
    *,
    actor: UUID,
    focus_day: date,
    pod_today: date,
    zone: ZoneInfo,
) -> PodMemberStatus:
    start_day = focus_day - timedelta(days=6)
    planned = db.scalars(plan_query(member.member_id, start_day, focus_day)).all()
    activities = db.scalars(
        activity_query(member.member_id, start_day, focus_day, zone)
        .where(eligible_for_groups(member.member_id))
    ).all()
    choices = load_choices(db, member.member_id, planned)
    credited = completed_ids(planned, activities, zone, choices)
    planned_count_by_day = Counter(w.scheduled_date for w in planned)
    completed_by_day = Counter(w.scheduled_date for w in planned if w.id in credited)
    active_days = {
        a.start_at.astimezone(zone).date() for a in activities if a.start_at is not None
    }

    week_days: list[PodDayCell] = []
    for offset in range(7):
        day = start_day + timedelta(days=offset)
        day_planned = planned_count_by_day[day]
        done = completed_by_day[day]
        if day_planned == 0:
            status: DayStatus = "extra_session" if day in active_days else "rest_day"
        elif done >= day_planned:
            status = "completed_plan"
        elif day >= pod_today:
            status = "planned_pending"
        else:
            status = "missed"
        week_days.append(PodDayCell(date=day, status=status))

    adherence = round(len(credited) / len(planned) * 100.0, 1) if planned else None
    return PodMemberStatus(
        member_id=member.member_id,
        display_name=member.display_name,
        role=member.role,
        is_self=member.member_id == actor,
        today_status=week_days[-1].status,
        today_planned_count=planned_count_by_day[focus_day],
        today_completed_count=completed_by_day[focus_day],
        adherence_7d_pct=adherence,
        week_days=week_days,
    )


@router.post("/pods", status_code=201)
def create_pod(body: PodCreateIn, actor: Actor, db: DB) -> PodOut:
    _lock(db, f"pod-create:{actor}")
    code = _new_invite_code()
    while db.scalar(select(TrainingPod.id).where(TrainingPod.invite_code == code)) is not None:
        code = _new_invite_code()
    pod = TrainingPod(
        owner_id=actor,
        invite_code=code,
        name=body.name.strip(),
        goal_label=body.goal_label.strip(),
        target_race_date=body.target_race_date,
        timezone=body.timezone,
        max_members=body.max_members,
    )
    db.add(pod)
    db.flush()
    db.add(
        TrainingPodMember(
            pod_id=pod.id,
            member_id=actor,
            display_name=body.display_name.strip(),
            role="owner",
        )
    )
    db.flush()
    return _pod_out(db, pod, "owner")


@router.get("/pods")
def list_pods(actor: Actor, db: DB) -> list[PodOut]:
    rows = db.execute(
        select(TrainingPod, TrainingPodMember.role)
        .join(TrainingPodMember, TrainingPodMember.pod_id == TrainingPod.id)
        .where(TrainingPodMember.member_id == actor)
        .order_by(TrainingPod.created_at.desc(), TrainingPod.id)
    ).all()
    return [_pod_out(db, pod, role) for pod, role in rows]


@router.post("/pods/join")
def join_pod(body: PodJoinIn, actor: Actor, db: DB, response: Response) -> PodOut:
    code = body.invite_code.strip().upper()
    pod = db.scalar(select(TrainingPod).where(TrainingPod.invite_code == code))
    if pod is None:
        raise HTTPException(status_code=404, detail="Pod not found")
    _lock(db, f"pod:{pod.id}")
    existing = db.scalar(
        select(TrainingPodMember).where(
            TrainingPodMember.pod_id == pod.id,
            TrainingPodMember.member_id == actor,
        )
    )
    if existing is not None:
        response.status_code = 200
        return _pod_out(db, pod, existing.role)
    current_count = int(
        db.scalar(
            select(func.count(TrainingPodMember.id)).where(TrainingPodMember.pod_id == pod.id)
        )
        or 0
    )
    if current_count >= pod.max_members:
        raise HTTPException(status_code=409, detail="Pod is full")
    db.add(
        TrainingPodMember(
            pod_id=pod.id,
            member_id=actor,
            display_name=body.display_name.strip(),
            role="member",
        )
    )
    db.flush()
    response.status_code = 201
    return _pod_out(db, pod, "member")


@router.get("/pods/{pod_id}/board")
def get_pod_board(
    pod_id: UUID,
    actor: Actor,
    db: DB,
    day: Annotated[date | None, Query(alias="date")] = None,
) -> PodBoardOut:
    pod, self_membership = _membership(db, pod_id, actor)
    zone = ZoneInfo(pod.timezone)
    pod_today = datetime.now(zone).date()
    focus_day = day or pod_today
    members = db.scalars(
        select(TrainingPodMember)
        .where(TrainingPodMember.pod_id == pod.id)
        .order_by(TrainingPodMember.joined_at, TrainingPodMember.id)
    ).all()
    names = {m.member_id: m.display_name for m in members}
    notes = db.scalars(
        select(TrainingPodNote)
        .where(TrainingPodNote.pod_id == pod.id, TrainingPodNote.local_date == focus_day)
        .order_by(TrainingPodNote.created_at, TrainingPodNote.id)
    ).all()
    return PodBoardOut(
        pod=_pod_out(db, pod, self_membership.role),
        date=focus_day,
        members=[
            _member_board_row(
                db, m, actor=actor, focus_day=focus_day, pod_today=pod_today, zone=zone
            )
            for m in members
        ],
        notes=[
            PodNoteOut(
                id=n.id,
                author_id=n.author_id,
                display_name=names.get(n.author_id, f"athlete-{str(n.author_id)[:8]}"),
                local_date=n.local_date,
                body=n.body,
                created_at=n.created_at,
            )
            for n in notes
        ],
    )


@router.post("/pods/{pod_id}/notes", status_code=201)
def add_pod_note(pod_id: UUID, body: PodNoteIn, actor: Actor, db: DB) -> PodNoteOut:
    pod, membership = _membership(db, pod_id, actor)
    _lock(db, f"pod:{pod.id}")
    note = TrainingPodNote(
        pod_id=pod.id,
        author_id=actor,
        local_date=body.local_date,
        body=body.body.strip(),
    )
    db.add(note)
    db.flush()
    return PodNoteOut(
        id=note.id,
        author_id=note.author_id,
        display_name=membership.display_name,
        local_date=note.local_date,
        body=note.body,
        created_at=note.created_at,
    )


@router.delete("/pods/{pod_id}/leave", status_code=204)
def leave_pod(pod_id: UUID, actor: Actor, db: DB) -> Response:
    pod, membership = _membership(db, pod_id, actor)
    _lock(db, f"pod:{pod.id}")
    was_owner = membership.role == "owner"
    db.delete(membership)
    db.flush()
    remaining = db.scalars(
        select(TrainingPodMember)
        .where(TrainingPodMember.pod_id == pod.id)
        .order_by(TrainingPodMember.joined_at, TrainingPodMember.id)
    ).all()
    if not remaining:
        db.delete(pod)
    elif was_owner:
        remaining[0].role = "owner"
        pod.owner_id = remaining[0].member_id
    db.flush()
    return Response(status_code=204)
