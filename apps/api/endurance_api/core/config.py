"""Self-host configuration. Health probes do not require secrets or a connection."""

from __future__ import annotations

import json
import os
from dataclasses import dataclass, field
from urllib.parse import urlsplit
from uuid import UUID


def database_url() -> str:
    return os.getenv("DATABASE_URL", "postgresql+psycopg://localhost/endurance")


def community_origin(value: str) -> str:
    """Only an operator-supplied HTTPS origin can receive community credentials."""
    if not value:
        return ""
    try:
        url = urlsplit(value)
        if (url.scheme == "https" and url.hostname and url.path in ("", "/")
                and not any(c in value for c in "@?#\\")
                and not any(c.isspace() or ord(c) < 32 for c in value)
                and (url.port is None or url.port > 0)):
            return value.rstrip("/")
    except ValueError:
        pass
    raise ValueError("COMMUNITY_URL must be an HTTPS origin")


def wearables_user_map(value: str) -> dict[UUID, UUID]:
    try:
        pairs = json.loads(value or "{}")
        if not isinstance(pairs, dict):
            raise ValueError
        result = {UUID(local): UUID(remote) for local, remote in pairs.items()}
        if len(set(result.values())) != len(pairs):
            raise ValueError
        return result
    except (ValueError, TypeError, AttributeError):
        raise ValueError("Invalid OPEN_WEARABLES_USERS mapping") from None


def wearables_server(value: str) -> str:
    if not value:
        return ""
    url = urlsplit(value)
    if (url.scheme != "https" or not url.hostname or url.username or url.password
            or url.query or url.fragment):
        raise ValueError("OPEN_WEARABLES_URL must be an HTTPS base URL")
    return value.rstrip("/")


@dataclass(frozen=True)
class Settings:
    database_url: str = field(repr=False)
    secret_key: str = field(repr=False)
    rp_id: str
    origin: str
    telegram_client_id: str
    smtp_host: str
    smtp_port: int
    smtp_from: str
    smtp_user: str
    smtp_password: str = field(repr=False)
    resend_api_key: str = field(default="", repr=False)
    resend_from: str = ""
    public_origin: str = ""
    demo_mode: bool = False
    artifact_store: str = "local"
    artifact_dir: str = "./data/artifacts"
    s3_endpoint_url: str = ""
    s3_bucket: str = ""
    s3_region: str = "us-east-1"
    s3_prefix: str = "raw"
    s3_access_key_id: str = field(default="", repr=False)
    s3_secret_access_key: str = field(default="", repr=False)
    ingestion_worker: bool = False
    max_upload_bytes: int = 32 * 1024 * 1024

    garmin_personal_owner: UUID | None = None
    garmin_personal_allow_all: bool = False
    garmin_vault_key: str = field(default="", repr=False)
    admin_user_id: UUID | None = None
    intervals_client_id: str = ""
    intervals_client_secret: str = field(default="", repr=False)
    intervals_redirect_uri: str = ""

    def garmin_personal_enabled_for(self, actor: UUID) -> bool:
        return self.garmin_personal_allow_all or self.garmin_personal_owner == actor

    def is_admin(self, actor: UUID) -> bool:
        owner = self.admin_user_id or self.garmin_personal_owner
        return owner is not None and actor == owner
    wearables_url: str = ""
    wearables_ca_file: str = ""
    wearables_key: str = field(default="", repr=False)
    wearables_users: dict[UUID, UUID] = field(default_factory=dict, repr=False)
    ai_coach_vault_key: str = field(default="", repr=False)
    ai_coach_default_provider: str = ""
    ai_coach_default_base_url: str = ""
    ai_coach_default_api_key: str = field(default="", repr=False)
    ai_coach_default_model: str = ""
    ai_coach_default_daily_token_limit: int = 50_000
    session_ttl_days: int = 30
    voice_transcribe_url: str = ""
    voice_transcribe_stream_url: str = ""
    voice_polish_enabled: bool = True
    voice_polish_url: str = ""
    voice_polish_model: str = "fast-7b"
    voice_polish_api_key: str = field(default="", repr=False)
    voice_polish_timeout_sec: float = 4.5
    feedback_telegram_bot_token: str = field(default="", repr=False)
    feedback_telegram_chat_id: str = ""
    feedback_notify_email: str = ""
    community_hub: bool = False
    community_edge: bool = False
    community_url: str = ""
    community_reviewers: frozenset[UUID] = frozenset()

    @classmethod
    def from_env(cls) -> Settings:
        return cls(
            database_url=database_url(),
            community_hub=os.getenv("COMMUNITY_HUB", "").lower() in ("1", "true", "yes"),
            community_edge=os.getenv("COMMUNITY_EDGE", "").lower() in ("1", "true", "yes"),
            community_url=community_origin(os.getenv("COMMUNITY_URL", "")),
            community_reviewers=frozenset(
                UUID(raw.strip()) for raw in os.getenv("COMMUNITY_REVIEWERS", "").split(",")
                if raw.strip()
            ),
            secret_key=os.getenv("SECRET_KEY", ""),
            garmin_vault_key=os.getenv("GARMIN_VAULT_KEY", ""),
            garmin_personal_owner=(
                UUID(owner) if (owner := os.getenv("GARMIN_PERSONAL_OWNER_ID")) else None
            ),
            admin_user_id=(
                UUID(admin) if (admin := os.getenv("ADMIN_USER_ID")) else None
            ),
            intervals_client_id=os.getenv("INTERVALS_CLIENT_ID", "").strip(),
            intervals_client_secret=os.getenv("INTERVALS_CLIENT_SECRET", "").strip(),
            intervals_redirect_uri=os.getenv("INTERVALS_REDIRECT_URI", "").strip(),
            garmin_personal_allow_all=(
                os.getenv("GARMIN_PERSONAL_ALLOW_ALL", "").strip().lower() in ("1", "true", "yes")
            ),
            wearables_url=wearables_server(os.getenv("OPEN_WEARABLES_URL", "")),
            wearables_ca_file=os.getenv("OPEN_WEARABLES_CA_FILE", ""),
            wearables_key=os.getenv("OPEN_WEARABLES_API_KEY", ""),
            wearables_users=wearables_user_map(os.getenv("OPEN_WEARABLES_USERS", "")),
            rp_id=os.getenv("WEBAUTHN_RP_ID", "localhost"),
            origin=os.getenv("WEBAUTHN_ORIGIN", "http://localhost:8080"),
            public_origin=(
                os.getenv("PUBLIC_ORIGIN")
                or os.getenv("OAUTH_ISSUER")
                or os.getenv("WEBAUTHN_ORIGIN", "http://localhost:8080")
            ),
            demo_mode=os.getenv("DEMO_MODE", "").strip().lower() in ("1", "true", "yes"),
            telegram_client_id=os.getenv("TELEGRAM_CLIENT_ID", ""),
            smtp_host=os.getenv("SMTP_HOST", ""),
            smtp_port=int(os.getenv("SMTP_PORT", "587")),
            smtp_from=os.getenv("SMTP_FROM", ""),
            smtp_user=os.getenv("SMTP_USER", ""),
            smtp_password=os.getenv("SMTP_PASSWORD", ""),
            resend_api_key=os.getenv("RESEND_API_KEY", "").strip(),
            resend_from=(os.getenv("RESEND_FROM") or os.getenv("SMTP_FROM") or "").strip(),
            artifact_store=os.getenv("STORAGE_BACKEND", "local"),
            artifact_dir=os.getenv("STORAGE_LOCAL_PATH", "./data/artifacts"),
            s3_endpoint_url=os.getenv("S3_ENDPOINT", ""),
            s3_bucket=os.getenv("S3_BUCKET", ""),
            s3_region=os.getenv("S3_REGION", "us-east-1"),
            s3_prefix=os.getenv("S3_PREFIX", "raw"),
            s3_access_key_id=os.getenv("S3_ACCESS_KEY_ID", ""),
            s3_secret_access_key=os.getenv("S3_SECRET_ACCESS_KEY", ""),
            ingestion_worker=os.getenv("INGESTION_WORKER", "").lower() in ("1", "true", "yes"),
            max_upload_bytes=int(os.getenv("MAX_UPLOAD_MB", "32")) * 1024 * 1024,
            ai_coach_vault_key=os.getenv("AI_COACH_VAULT_KEY", ""),
            ai_coach_default_provider=os.getenv("AI_COACH_DEFAULT_PROVIDER", "").strip().lower(),
            ai_coach_default_base_url=os.getenv("AI_COACH_DEFAULT_BASE_URL", "").strip(),
            ai_coach_default_api_key=os.getenv("AI_COACH_DEFAULT_API_KEY", "").strip(),
            ai_coach_default_model=os.getenv("AI_COACH_DEFAULT_MODEL", "").strip(),
            ai_coach_default_daily_token_limit=max(
                0, int(os.getenv("AI_COACH_DEFAULT_DAILY_TOKEN_LIMIT", "50000"))
            ),
            session_ttl_days=min(365, max(1, int(os.getenv("SESSION_TTL_DAYS", "30")))),
            voice_transcribe_url=os.getenv("VOICE_TRANSCRIBE_URL", "").strip(),
            voice_transcribe_stream_url=os.getenv("VOICE_TRANSCRIBE_STREAM_URL", "").strip(),
            voice_polish_enabled=(
                os.getenv("VOICE_POLISH_ENABLED", "true").strip().lower()
                not in ("0", "false", "no", "off")
            ),
            voice_polish_url=os.getenv("VOICE_POLISH_URL", "").strip(),
            voice_polish_model=os.getenv("VOICE_POLISH_MODEL", "fast-7b").strip() or "fast-7b",
            voice_polish_api_key=os.getenv("VOICE_POLISH_API_KEY", "").strip(),
            voice_polish_timeout_sec=max(
                0.5, float(os.getenv("VOICE_POLISH_TIMEOUT_SEC", "4.5") or "4.5")
            ),
            feedback_telegram_bot_token=os.getenv("FEEDBACK_TELEGRAM_BOT_TOKEN", "").strip(),
            feedback_telegram_chat_id=os.getenv("FEEDBACK_TELEGRAM_CHAT_ID", "").strip(),
            feedback_notify_email=os.getenv("FEEDBACK_NOTIFY_EMAIL", "").strip(),
        )
