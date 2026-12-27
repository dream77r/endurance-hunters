"""Типизированные порты закрытого облачного контура `/ee`.

AGPL-код знает только протоколы, но не реализации. Self-host оставляет порты
пустыми и работает на ручных/BYOK-сценариях; облако при старте регистрирует
свои адаптеры. Ядро никогда не импортирует `/ee`.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, fields
from typing import Protocol, runtime_checkable
from uuid import UUID

from sqlalchemy.orm import Session


@runtime_checkable
class OAuthRelayPort(Protocol):
    """1-click OAuth-релей к устройствам и сервисам (Garmin, Wahoo, Oura...)."""

    def authorize_url(self, provider: str, redirect_uri: str) -> str:
        """Вернуть URL согласия провайдера."""
        ...

    def exchange_code(self, provider: str, code: str) -> dict[str, str]:
        """Обменять код на токены; ключи — по контракту провайдера."""
        ...


@runtime_checkable
class BillingAndPayoutPort(Protocol):
    """Подписки атлетов и агентские выплаты живым тренерам."""

    def create_subscription(self, athlete_id: str, plan: str) -> str:
        """Создать подписку и вернуть идентификатор платежа."""
        ...

    def payout(self, coach_id: str, amount_minor: int, currency: str) -> str:
        """Инициировать выплату тренеру и вернуть идентификатор перевода."""
        ...


@runtime_checkable
class ManagedAICoachPort(Protocol):
    """Встроенный облачный ИИ-тренер по подписке (без ключа пользователя)."""

    def reply(self, athlete_id: str, prompt: str) -> str:
        """Ответ тренера на запрос атлета."""
        ...


@runtime_checkable
class GlobalAntiCheatPort(Protocol):
    """Глобальные лиги: проверка честности результата челленджа."""

    def score_result(self, challenge_slug: str, activity_id: str) -> float:
        """Оценка доверия результату от 0.0 до 1.0."""
        ...


@dataclass(slots=True)
class ExtensionRegistry:
    """Реестр необязательных возможностей облака.

    Все порты по умолчанию `None`: self-host работает без `/ee`.
    """

    oauth_relay: OAuthRelayPort | None = None
    billing: BillingAndPayoutPort | None = None
    managed_ai_coach: ManagedAICoachPort | None = None
    anti_cheat: GlobalAntiCheatPort | None = None
    coach_limit: Callable[[Session, UUID, int], int] | None = None

    def set_oauth_relay(self, port: OAuthRelayPort) -> None:
        self.oauth_relay = port

    def set_billing(self, port: BillingAndPayoutPort) -> None:
        self.billing = port

    def set_managed_ai_coach(self, port: ManagedAICoachPort) -> None:
        self.managed_ai_coach = port

    def set_anti_cheat(self, port: GlobalAntiCheatPort) -> None:
        self.anti_cheat = port

    def enabled_ports(self) -> tuple[str, ...]:
        """Имена заполненных портов — для диагностики и `/api/v1/health`."""
        return tuple(field.name for field in fields(self) if getattr(self, field.name) is not None)


def daily_limit(db: Session, owner: UUID, base: int) -> int:
    """Resolve the server allowance using the current application's policy."""
    registry = getattr(db, "info", {}).get("extensions")
    if isinstance(registry, ExtensionRegistry) and registry.coach_limit is not None:
        return registry.coach_limit(db, owner, base)
    return base
