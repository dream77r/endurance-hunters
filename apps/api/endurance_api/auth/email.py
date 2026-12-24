"""Confirm possession of the mailbox before allowing the holder to set a password."""

import hashlib
import hmac
import json
import os
import secrets
import smtplib
import ssl
import urllib.error
import urllib.request
from email.message import EmailMessage
from threading import Semaphore
from typing import Annotated, Literal

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from argon2.low_level import Type
from fastapi import APIRouter, HTTPException, Request, Response
from fastapi.responses import JSONResponse
from pydantic import BaseModel, EmailStr, Field, SecretStr
from sqlalchemy import func, select, text
from sqlalchemy.dialects.postgresql import insert

from endurance_api.core.config import Settings
from endurance_api.core.db import DB
from endurance_api.core.security import (
    DEMO_IDS,
    AccessToken,
    issue_session,
    signing_key,
    unauthorized,
)
from endurance_api.models.user import User

router = APIRouter(prefix="/auth/email")
hasher = PasswordHasher(type=Type.ID, memory_cost=19456, time_cost=2, parallelism=1)
dummy_hash = hasher.hash(secrets.token_urlsafe())
# Keep memory-hard operations within the self-host container's memory budget.
hash_slots = Semaphore(2)
Password = Annotated[SecretStr, Field(min_length=12, max_length=256)]


class Mailbox(BaseModel):
    email: EmailStr


class Login(Mailbox):
    password: Password


class Confirmation(BaseModel):
    token: Annotated[str, Field(min_length=1, max_length=128)]
    password: Password


class OtpStart(BaseModel):
    email: EmailStr
    locale: Literal["ru", "en"] = "ru"


class OtpVerify(BaseModel):
    email: EmailStr
    code: Annotated[str, Field(min_length=6, max_length=6, pattern=r"^\d{6}$")]


OTP_MAX_ATTEMPTS = 5
OTP_RESEND_COOLDOWN_SECONDS = 60
RESEND_EMAILS_URL = "https://api.resend.com/emails"


def email_configured(settings: Settings) -> bool:
    has_resend = bool(settings.resend_api_key and settings.resend_from)
    has_smtp = bool(settings.smtp_host and settings.smtp_from)
    return has_resend or has_smtp


def _send_via_resend(settings: Settings, address: str, subject: str, body_text: str) -> None:
    payload = json.dumps(
        {
            "from": settings.resend_from,
            "to": [address],
            "subject": subject,
            "text": body_text,
        }
    ).encode("utf-8")
    req = urllib.request.Request(
        RESEND_EMAILS_URL,
        data=payload,
        method="POST",
        headers={
            "Authorization": f"Bearer {settings.resend_api_key}",
            "Content-Type": "application/json",
            "User-Agent": "endurance-hunters/0.1",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=10) as resp:
            if resp.status >= 400:
                raise HTTPException(503, "Email delivery unavailable")
    except (urllib.error.HTTPError, urllib.error.URLError, TimeoutError, OSError) as exc:
        raise HTTPException(503, "Email delivery unavailable") from exc


def _send_via_smtp(settings: Settings, address: str, subject: str, body_text: str) -> None:
    mail = EmailMessage()
    mail["From"], mail["To"], mail["Subject"] = settings.smtp_from, address, subject
    mail.set_content(body_text)
    try:
        with smtplib.SMTP(settings.smtp_host, settings.smtp_port, timeout=5) as smtp:
            smtp.starttls(context=ssl.create_default_context())
            if settings.smtp_user:
                smtp.login(settings.smtp_user, settings.smtp_password)
            smtp.send_message(mail)
    except (OSError, smtplib.SMTPException) as exc:
        raise HTTPException(503, "Email delivery unavailable") from exc


def _send_message(settings: Settings, address: str, subject: str, body_text: str) -> None:
    if settings.resend_api_key and settings.resend_from:
        _send_via_resend(settings, address, subject, body_text)
        return
    if settings.smtp_host and settings.smtp_from:
        _send_via_smtp(settings, address, subject, body_text)
        return
    raise HTTPException(503, "Configure SMTP or Resend for email sign-in")


def send_verification(settings: Settings, address: str, token: str) -> None:
    _send_message(
        settings,
        address,
        "Endurance Hunters",
        f"Email confirmation code / Код подтверждения почты:\n{token}\n",
    )


def send_otp_email(settings: Settings, address: str, code: str, locale: str = "ru") -> None:
    if locale == "en":
        subject = "Your Endurance Hunters sign-in code"
        body_text = (
            f"Your sign-in code: {code}\n\n"
            "This code expires in 15 minutes. If you didn't request it, "
            "you can safely ignore this email.\n"
        )
    else:
        subject = "Код входа в Endurance Hunters"
        body_text = (
            f"Ваш код для входа: {code}\n\n"
            "Код действует 15 минут. Если вы не запрашивали вход, "
            "просто проигнорируйте это письмо.\n"
        )
    _send_message(settings, address, subject, body_text)


def token_hash(token: str) -> bytes:
    return hashlib.sha256(token.encode()).digest()


def otp_hash(secret_key: str, email: str, code: str) -> bytes:
    return hmac.new(
        secret_key.encode(),
        f"eh-otp:{email}:{code}".encode(),
        hashlib.sha256,
    ).digest()


@router.post("/otp/start", status_code=202)
def otp_start(body: OtpStart, db: DB, request: Request) -> Response:
    address = str(body.email).strip().lower()
    settings = request.app.state.settings
    send_otp = getattr(request.app.state, "send_otp_email", None)
    if send_otp is None and not email_configured(settings):
        raise HTTPException(503, "Configure SMTP or Resend for email sign-in")

    db.execute(text("DELETE FROM email_confirmations WHERE expires_at <= clock_timestamp()"))

    existing_user = db.scalar(select(User.id).where(func.lower(User.email) == address))
    if existing_user is not None and existing_user in DEMO_IDS:
        return Response(status_code=202)

    code = f"{secrets.randbelow(1_000_000):06d}"
    digest = otp_hash(signing_key(request), address, code)
    stored = db.scalar(
        text(
            f"""
            INSERT INTO email_confirmations (token_hash, email, expires_at, attempts, sent_at)
            VALUES (:hash, :email, now() + interval '15 minutes', 0, now())
            ON CONFLICT (email) DO UPDATE
                SET token_hash = EXCLUDED.token_hash,
                    expires_at = EXCLUDED.expires_at,
                    attempts = 0,
                    sent_at = now()
                WHERE email_confirmations.sent_at
                    <= clock_timestamp() - interval '{OTP_RESEND_COOLDOWN_SECONDS} seconds'
            RETURNING id
            """
        ),
        {"hash": digest, "email": address},
    )
    if stored is not None:
        if send_otp is not None:
            send_otp(address, code, body.locale)
        else:
            send_otp_email(settings, address, code, body.locale)
    return Response(status_code=202)


@router.post("/otp/verify", response_model=AccessToken)
def otp_verify(body: OtpVerify, db: DB, request: Request) -> AccessToken | JSONResponse:
    address = str(body.email).strip().lower()
    row = db.execute(
        text(
            """
            SELECT id, token_hash, attempts
            FROM email_confirmations
            WHERE email = :email AND expires_at > clock_timestamp()
            FOR UPDATE
            """
        ),
        {"email": address},
    ).mappings().first()
    if row is None:
        raise unauthorized()

    expected = otp_hash(signing_key(request), address, body.code)
    if not hmac.compare_digest(bytes(row["token_hash"]), expected):
        if int(row["attempts"]) + 1 >= OTP_MAX_ATTEMPTS:
            db.execute(text("DELETE FROM email_confirmations WHERE id = :id"), {"id": row["id"]})
        else:
            db.execute(
                text("UPDATE email_confirmations SET attempts = attempts + 1 WHERE id = :id"),
                {"id": row["id"]},
            )
        # Return JSONResponse instead of HTTPException so db.begin() commits attempts.
        return JSONResponse(status_code=401, content={"detail": "Unauthorized"})

    db.execute(text("DELETE FROM email_confirmations WHERE id = :id"), {"id": row["id"]})

    user_id = db.scalar(select(User.id).where(func.lower(User.email) == address))
    if user_id is not None and user_id in DEMO_IDS:
        raise unauthorized()
    if user_id is None:
        user_id = db.scalar(
            insert(User)
            .values(email=address, password_hash=None)
            .on_conflict_do_nothing(index_elements=[User.email])
            .returning(User.id)
        )
    if user_id is None:
        user_id = db.scalar(select(User.id).where(func.lower(User.email) == address))
    if user_id is None or user_id in DEMO_IDS:
        raise unauthorized()
    return issue_session(user_id, request)


@router.post("/start", status_code=202)
def start(body: Mailbox, db: DB, request: Request) -> Response:
    db.execute(text("DELETE FROM email_confirmations WHERE expires_at <= now()"))
    if db.scalar(select(User.id).where(User.email == body.email)) is None:
        token = secrets.token_urlsafe(32)
        pending_id = db.scalar(
            text("""
            INSERT INTO email_confirmations (token_hash, email, expires_at)
            VALUES (:hash, :email, now() + interval '15 minutes')
            ON CONFLICT (email) DO NOTHING RETURNING id
        """),
            {"hash": token_hash(token), "email": body.email},
        )
        if pending_id is not None:
            request.app.state.send_verification(body.email, token)
    return Response(status_code=202)


@router.post("/confirm", status_code=201)
def confirm(body: Confirmation, db: DB, request: Request) -> AccessToken:
    email = db.scalar(
        text("""
        DELETE FROM email_confirmations WHERE token_hash = :hash AND expires_at > clock_timestamp()
        RETURNING email
    """),
        {"hash": token_hash(body.token)},
    )
    if email is None:
        raise unauthorized()
    with hash_slots:
        digest = hasher.hash(body.password.get_secret_value())
    user_id = db.scalar(
        insert(User)
        .values(email=email, password_hash=digest)
        .on_conflict_do_nothing(index_elements=[User.email])
        .returning(User.id)
    )
    if user_id is None:
        raise HTTPException(409, "Email already registered")
    return issue_session(user_id, request)


@router.post("/login")
def login(body: Login, db: DB, request: Request) -> AccessToken:
    user = db.scalar(select(User).where(User.email == body.email))
    # Older seed installations used a publicly documented password.
    legacy_demo = body.email in {
        "alex@demo.endurancehunters.org",
        "maya@demo.endurancehunters.org",
        os.getenv("DEMO_EMAIL"),
    } and body.password.get_secret_value() == "EnduranceDemo2026!"
    if user and (user.id in DEMO_IDS or legacy_demo):
        user = None
    digest = user.password_hash if user and user.password_hash else dummy_hash
    try:
        with hash_slots:
            hasher.verify(digest, body.password.get_secret_value())
    except VerifyMismatchError as exc:
        raise unauthorized() from exc
    if user is None:
        raise unauthorized()
    return issue_session(user.id, request)
