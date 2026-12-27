"""One club API for the community host and its authenticated diary clients."""

from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.orm import Session

from endurance_api.core.db import DB
from endurance_api.models.community_sync import Delivery
from endurance_api.routers import community, community_hub
from endurance_api.services import community_groups as groups
from endurance_api.services import community_hub as hub
from endurance_api.services import community_sync as sync


@dataclass
class Access:
    db: Session
    profile: hub.Profile
    client: sync.Member | None = None

    @property
    def me(self) -> UUID:
        return self.profile.id

    def visibility(self, club: UUID | None, choice: groups.Visibility):
        if not self.client:
            groups.visibility(self.db, self.me, club, choice)
            return sync.Ack(ok=True)
        # Opt-ins require a live confirmation. Opt-outs survive restarts under
        # the same owner, destination and profile as workout withdrawals.
        kind = "club_stats" if club else "global_stats"
        scope = club or self.me
        job = self.db.get(Delivery, self.client.key(scope, "visibility", kind))
        if choice.enabled:
            if job and job.status == "withdrawing":
                raise HTTPException(409, "Withdrawal still in progress")
            path = f"/groups/{club}/stats" if club else "/groups/global"
            return sync.remote(self.client.app, "POST", path, sync.Ack,
                               token=self.client.token, data={"enabled": True})
        if not job:
            job = Delivery(
                owner_id=self.client.owner, profile_id=self.me, server=self.client.server,
                challenge_id=scope, fingerprint="visibility", kind=kind,
            )
            self.db.add(job)
        job.status = "withdrawing"
        job.check_at = datetime.now(UTC)
        return community._result(sync.dispatch(self.client, job))

    def post(
        self,
        path: str,
        apply: Callable[[], None],
        data: hub.Input | None = None,
    ) -> sync.Ack:
        if self.client:
            return sync.remote(
                self.client.app,
                "POST",
                path,
                sync.Ack,
                token=self.client.token,
                data=data.model_dump(
                    mode="json", exclude_defaults=isinstance(data, groups.GroupIn)
                ) if data else {},
            )
        apply()
        return sync.Ack(ok=True)


def _local(user: community.Member) -> Access:
    return Access(user.db, user.profile, user if user.link else None)


def _host(db: DB, profile: community_hub.Member) -> Access:
    return Access(db, profile)


def _routes(prefix: str, access: Callable[..., Access]) -> APIRouter:
    api = APIRouter(prefix=prefix, tags=["community-groups"])

    @api.get("/groups")
    def overview(user: Annotated[Access, Depends(access)]) -> groups.Groups:
        if user.client:
            return sync.remote(
                user.client.app,
                "GET",
                "/groups",
                groups.Groups,
                token=user.client.token,
            )
        return groups.overview(user.db, user.me)

    @api.post("/groups")
    def create(user: Annotated[Access, Depends(access)], body: groups.GroupIn) -> sync.Ack:
        return user.post("/groups", lambda: groups.create(user.db, user.me, body), body)

    @api.post("/groups/global")
    def global_visibility(
        user: Annotated[Access, Depends(access)], body: groups.Visibility
    ):
        return user.visibility(None, body)

    @api.post("/groups/invitations/preview")
    def preview(user: Annotated[Access, Depends(access)], body: groups.Ticket) -> groups.Preview:
        if user.client:
            return sync.remote(user.client.app, "POST", "/groups/invitations/preview",
                               groups.Preview, token=user.client.token, data=body.model_dump())
        return groups.preview(user.db, body)

    @api.post("/groups/{club}/invite")
    def issue(user: Annotated[Access, Depends(access)], club: UUID) -> groups.IssuedTicket:
        if user.client:
            return sync.remote(user.client.app, "POST", f"/groups/{club}/invite",
                               groups.IssuedTicket, token=user.client.token)
        return groups.issue(user.db, user.me, club)

    @api.post("/groups/{club}/accept")
    def accept(user: Annotated[Access, Depends(access)], club: UUID, body: groups.Ticket):
        return user.post(f"/groups/{club}/accept",
                         lambda: groups.accept(user.db, user.me, club, body), body)

    @api.post("/groups/{club}/requests/{request_id}/{action}")
    def decide(
        user: Annotated[Access, Depends(access)], club: UUID, request_id: UUID,
        action: groups.Decision,
    ):
        return user.post(f"/groups/{club}/requests/{request_id}/{action}",
                         lambda: groups.decide(user.db, user.me, club, request_id, action))

    @api.post("/groups/{club}/members/{member}/remove")
    def remove(user: Annotated[Access, Depends(access)], club: UUID, member: UUID):
        return user.post(f"/groups/{club}/members/{member}/remove",
                         lambda: groups.remove(user.db, user.me, club, member))

    @api.post("/groups/{club}/stats")
    def club_visibility(
        user: Annotated[Access, Depends(access)], club: UUID, body: groups.Visibility
    ):
        return user.visibility(club, body)

    @api.post("/groups/{club}/challenges")
    def race(user: Annotated[Access, Depends(access)], club: UUID, body: groups.RaceIn) -> sync.Ack:
        return user.post(
            f"/groups/{club}/challenges",
            lambda: groups.race(user.db, user.profile, club, body),
            body,
        )

    @api.post("/groups/{club}/events")
    def schedule(
        user: Annotated[Access, Depends(access)], club: UUID, body: groups.EventIn
    ) -> sync.Ack:
        return user.post(
            f"/groups/{club}/events",
            lambda: groups.schedule(user.db, user.me, club, body),
            body,
        )

    @api.post("/groups/{club}/{action}")
    def membership(
        user: Annotated[Access, Depends(access)], club: UUID, action: groups.ClubAction
    ) -> sync.Ack:
        return user.post(
            f"/groups/{club}/{action}",
            lambda: groups.membership(user.db, user.me, club, action),
        )

    @api.post("/events/{event_id}/attendance")
    def record(
        user: Annotated[Access, Depends(access)], event_id: UUID, body: groups.Attendance
    ) -> sync.Ack:
        return user.post(
            f"/events/{event_id}/attendance",
            lambda: groups.event(user.db, user.me, event_id, body),
            body,
        )

    @api.post("/events/{event_id}/{action}")
    def event(
        user: Annotated[Access, Depends(access)], event_id: UUID, action: groups.EventAction
    ) -> sync.Ack:
        return user.post(
            f"/events/{event_id}/{action}",
            lambda: groups.event(user.db, user.me, event_id, action),
        )

    return api


router = _routes("/community", _local)
hub_router = _routes("/community-hub", _host)
