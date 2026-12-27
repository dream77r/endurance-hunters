"""FastAPI-приложение открытого ядра Endurance Hunters (AGPL-3.0-only)."""

from __future__ import annotations

import asyncio
import logging
import re
import threading
from collections.abc import Callable
from contextlib import asynccontextmanager
from functools import partial

import endurance_core
from fastapi import Depends, FastAPI, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from sqlalchemy import create_engine
from starlette.middleware.base import RequestResponseEndpoint
from starlette.responses import Response

from endurance_api import coaching
from endurance_api.auth import email, passkeys, telegram
from endurance_api.core.config import Settings
from endurance_api.core.extensions import ExtensionRegistry
from endurance_api.core.security import signing_key
from endurance_api.mcp_server import server
from endurance_api.routers import (
    activities,
    ai_coach,
    athlete_facts,
    calendar,
    card_discussion,
    community,
    community_groups,
    community_hub,
    community_records,
    feedback,
    integrations,
    oauth,
    planning,
    pods,
    profile,
    public_beta,
    social,
    state_window,
    tokens,
)
from endurance_api.services import community_sync, feedback_notify, worker_queue
from endurance_api.services.garmin_details import run_detail_due
from endurance_api.services.garmin_schedule import (
    run_activity_due,
    run_calendar_and_full_due,
)
from endurance_api.services.storage import build_archive_store

GATEWAY_PREFIXES = ("/api/v1/tokens", "/api/v1/ai/", "/api/v1/oauth/", "/api/mcp")

PRIVATE_PREFIXES = (
    *GATEWAY_PREFIXES,
    "/api/v1/community",
    "/api/v1/athletes/",
    "/api/v1/auth/",
    "/api/v1/activities",
    "/api/v1/athlete-facts",
    "/api/v1/profile",
    "/api/v1/integrations",
    "/api/v1/state-window",
    "/api/v1/plans",
    "/api/v1/calendar",
    "/api/v1/thresholds",
    "/api/v1/workouts",
    "/api/v1/privacy-zones",
    "/api/v1/social/",
    "/api/v1/clubs",
    "/api/v1/pods",
    "/api/v1/challenges",
    "/api/v1/achievements",
    "/api/v1/coaches/",
    "/api/v1/waitlist",
    "/api/v1/feedback",
    "/api/v1/admin/feedback",
)

_PUBLIC_SHOWCASE = re.compile(r"^/api/v1/coaches/[^/]+/showcase$")


def _social_input_path(path: str) -> bool:
    if path.startswith(
        (
            "/api/v1/community",
            "/api/v1/privacy-zones",
            "/api/v1/social/",
            "/api/v1/clubs",
            "/api/v1/pods",
            "/api/v1/challenges",
            "/api/v1/achievements",
            "/api/v1/coaches/",
        )
    ):
        return True
    return path.startswith("/api/v1/activities/") and path.endswith(
        ("/survey", "/feedback")
    )


def _schedule_loop(
    target: Callable[..., None], app: FastAPI, stop: threading.Event
) -> None:
    while not stop.is_set():
        try:
            target(app, stop)
        except Exception:
            logging.getLogger(__name__).error("Garmin scheduler could not finish the check")
        stop.wait(30)


def _private_path(request: Request) -> bool:
    """Public challenge and coach showcase pages may be cached by a proxy."""
    path = request.url.path
    if request.method == "GET" and _PUBLIC_SHOWCASE.fullmatch(path):
        return False
    if path.startswith("/api/v1/c/"):
        return False
    return path.startswith(PRIVATE_PREFIXES)


def create_app(
    registry: ExtensionRegistry | None = None, *, settings: Settings | None = None
) -> FastAPI:
    """Собрать приложение с явно переданным реестром расширений."""
    config = settings or Settings.from_env()
    engine = create_engine(config.database_url, pool_pre_ping=True, hide_parameters=True)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        stop = threading.Event()
        worker = None
        if config.ingestion_worker:
            worker = threading.Thread(
                target=worker_queue.serve, args=(engine, app.state.archive, stop),
                name="ingestion-worker",
            )
            worker.start()

        schedulers: list[threading.Thread] = []
        if community_sync.destination(config):
            delivery = threading.Thread(
                target=community_sync.worker, args=(app, stop), name="community-sync"
            )
            delivery.start()
            schedulers.append(delivery)
        if (config.garmin_personal_owner or config.garmin_personal_allow_all) and (
            config.garmin_vault_key
        ):
            for name, target in (
                ("garmin-activity-scheduler", run_activity_due),
                ("garmin-detail-scheduler", run_detail_due),
                ("garmin-full-scheduler", run_calendar_and_full_due),
            ):
                thread = threading.Thread(
                    target=_schedule_loop, args=(target, app, stop), name=name
                )
                thread.start()
                schedulers.append(thread)
        try:
            yield
        finally:
            stop.set()
            if worker:
                await asyncio.to_thread(worker.join)
            for thread in schedulers:
                await asyncio.to_thread(thread.join)
            engine.dispose()

    app = FastAPI(
        lifespan=lifespan,
        title="Endurance Hunters API",
        version=endurance_core.core_version(),
    )
    app.state.extensions = registry if registry is not None else ExtensionRegistry()

    app.state.settings = config
    app.state.engine = engine
    app.state.archive = build_archive_store(config)
    # Tests inject an httpx transport; production uses real HTTPS to intervals.icu.
    app.state.community_transport = None
    app.state.intervals_transport = None
    app.state.garmin_transport = None
    app.state.garmin_tokens = {}
    app.state.garmin_calendar_transport = None
    app.state.garmin_connect_transport = None
    app.state.garmin_login_pending = {}
    app.state.garmin_login_lock = threading.Lock()
    app.state.wearables_transport = None
    app.state.send_verification = partial(email.send_verification, config)
    app.state.send_otp_email = partial(email.send_otp_email, config)
    app.state.notify_feedback = feedback_notify.notify_feedback
    app.state.telegram_keys = telegram.TelegramJWKClient(telegram.JWKS_URI, timeout=5)
    for router in (email.router, passkeys.router, telegram.router):
        app.include_router(router, prefix="/api/v1", dependencies=[Depends(signing_key)])
    app.include_router(server.router)
    app.include_router(oauth.router)
    app.include_router(tokens.router, prefix="/api/v1")
    app.include_router(calendar.router, prefix="/api/v1")
    app.include_router(coaching.router, prefix="/api/v1")
    app.include_router(activities.router, prefix="/api/v1")
    app.include_router(athlete_facts.router, prefix="/api/v1")
    app.include_router(profile.router, prefix="/api/v1")
    app.include_router(integrations.router, prefix="/api/v1")
    app.include_router(state_window.router, prefix="/api/v1")
    app.include_router(planning.router, prefix="/api/v1")
    app.include_router(social.router, prefix="/api/v1")
    app.include_router(community.router, prefix="/api/v1")
    app.include_router(community_groups.router, prefix="/api/v1")
    app.include_router(community_records.router, prefix="/api/v1")
    if config.community_hub:
        app.include_router(community_hub.router, prefix="/api/v1")
        app.include_router(community_groups.hub_router, prefix="/api/v1")
        app.include_router(community_records.hub_router, prefix="/api/v1")
    app.include_router(pods.router, prefix="/api/v1")
    app.include_router(public_beta.router, prefix="/api/v1")
    app.include_router(card_discussion.router, prefix="/api/v1")
    app.include_router(ai_coach.router, prefix="/api/v1")
    app.include_router(feedback.router, prefix="/api/v1")

    @app.middleware("http")
    async def response_headers(request: Request, call_next: RequestResponseEndpoint) -> Response:
        private = _private_path(request)
        try:
            response = await call_next(request)
        except Exception:
            if not private:
                raise
            logging.getLogger(__name__).exception(
                "Unhandled error on private path %s", request.url.path
            )
            # An unexpected private error must not be cached either.
            return JSONResponse(
                {"detail": "Internal server error"},
                status_code=500,
                headers={"Cache-Control": "no-store"},
            )
        if private:
            response.headers["Cache-Control"] = "no-store"
        # Both FastAPI auth failures and JSON-RPC scope errors need the same discovery URL.
        if request.url.path == "/api/mcp" or request.url.path.startswith("/api/v1/ai/context/"):
            challenge = response.headers.get("WWW-Authenticate")
            if challenge:
                metadata = oauth.issuer(request) + oauth.MCP_METADATA
                separator = " " if challenge == "Bearer" else ", "
                response.headers["WWW-Authenticate"] = (
                    f'{challenge}{separator}resource_metadata="{metadata}"'
                )
        return response

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, exc: RequestValidationError):
        if request.url.path.startswith(GATEWAY_PREFIXES):
            return JSONResponse({"detail": "Invalid gateway input"}, status_code=422)
        if request.url.path.startswith("/api/v1/auth/"):
            return JSONResponse({"detail": "Invalid authentication input"}, status_code=422)
        if (request.url.path.startswith("/api/v1/integrations/")
                or request.url.path.endswith("/device/intervals")):
            return JSONResponse({"detail": "Invalid integration input"}, status_code=422)
        if request.url.path.startswith("/api/v1/state-window"):
            return JSONResponse({"detail": "Invalid state window input"}, status_code=422)
        if request.url.path.startswith("/api/v1/athlete-facts"):
            return JSONResponse({"detail": "Invalid athlete facts input"}, status_code=422)
        if request.url.path.startswith(
            ("/api/v1/plans", "/api/v1/thresholds", "/api/v1/workouts")
        ):
            return JSONResponse({"detail": "Invalid planning input"}, status_code=422)
        if request.url.path.startswith("/api/v1/waitlist"):
            return JSONResponse({"detail": "Invalid waitlist input"}, status_code=422)
        if _social_input_path(request.url.path):
            return JSONResponse({"detail": "Invalid social input"}, status_code=422)
        return await request_validation_exception_handler(request, exc)

    @app.get("/api/v1/health")
    def health() -> dict[str, str]:
        """Здоровье процесса и версия скомпилированного Rust-ядра."""
        return {"status": "ok", "core_version": endurance_core.core_version()}

    return app


app = create_app()
