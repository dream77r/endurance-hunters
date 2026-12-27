"""Здоровье API и контракт ExtensionRegistry."""

from __future__ import annotations

import endurance_core
from fastapi.testclient import TestClient

from endurance_api.core.extensions import (
    BillingAndPayoutPort,
    ExtensionRegistry,
    GlobalAntiCheatPort,
    ManagedAICoachPort,
    OAuthRelayPort,
)
from endurance_api.main import app, create_app


def test_health_reports_rust_core_version() -> None:
    response = TestClient(app).get("/api/v1/health")

    assert response.status_code == 200
    assert response.json() == {
        "status": "ok",
        "core_version": endurance_core.core_version(),
    }


def test_registry_is_empty_for_self_host_by_default() -> None:
    registry = ExtensionRegistry()

    assert registry.enabled_ports() == ()
    assert registry.oauth_relay is None
    assert registry.billing is None
    assert registry.managed_ai_coach is None
    assert registry.anti_cheat is None


def test_registry_accepts_typed_cloud_ports() -> None:
    class Relay:
        def authorize_url(self, provider: str, redirect_uri: str) -> str:
            return f"https://relay.example/{provider}?redirect={redirect_uri}"

        def exchange_code(self, provider: str, code: str) -> dict[str, str]:
            return {"provider": provider, "code": code}

    class Billing:
        def create_subscription(self, athlete_id: str, plan: str) -> str:
            return f"sub_{athlete_id}_{plan}"

        def payout(self, coach_id: str, amount_minor: int, currency: str) -> str:
            return f"payout_{coach_id}_{amount_minor}_{currency}"

    class Coach:
        def reply(self, athlete_id: str, prompt: str) -> str:
            return f"{athlete_id}: {prompt}"

    class AntiCheat:
        def score_result(self, challenge_slug: str, activity_id: str) -> float:
            return 1.0

    registry = ExtensionRegistry()
    registry.set_oauth_relay(Relay())
    registry.set_billing(Billing())
    registry.set_managed_ai_coach(Coach())
    registry.set_anti_cheat(AntiCheat())

    assert isinstance(registry.oauth_relay, OAuthRelayPort)
    assert isinstance(registry.billing, BillingAndPayoutPort)
    assert isinstance(registry.managed_ai_coach, ManagedAICoachPort)
    assert isinstance(registry.anti_cheat, GlobalAntiCheatPort)
    assert registry.enabled_ports() == ("oauth_relay", "billing", "managed_ai_coach", "anti_cheat")
    assert registry.billing.payout("coach-1", 5000, "RUB") == "payout_coach-1_5000_RUB"


def test_app_keeps_shared_registry() -> None:
    registry = ExtensionRegistry()
    built_app = create_app(registry)
    client = TestClient(built_app)

    assert client.get("/api/v1/health").status_code == 200
    assert built_app.state.extensions is registry


def test_optional_limit_policy():
    from uuid import uuid4

    from sqlalchemy.orm import Session

    from endurance_api.core.extensions import daily_limit

    owner = uuid4()
    db = Session()
    assert daily_limit(db, owner, 25) == 25
    db.info["extensions"] = ExtensionRegistry(coach_limit=lambda session, user, base: (
        base + 1 if user == owner else base
    ))
    assert daily_limit(db, owner, 25) == 26
    assert daily_limit(db, uuid4(), 25) == 25
