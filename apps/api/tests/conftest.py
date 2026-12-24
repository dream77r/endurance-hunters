"""Integration tests own their database. Never read a developer's DATABASE_URL."""

import os
import secrets
import subprocess
import sys
import time
from dataclasses import replace
from pathlib import Path
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import Engine, create_engine, text
from sqlalchemy.exc import OperationalError

from endurance_api.core.config import Settings
from endurance_api.main import create_app


@pytest.fixture(scope="session")
def database_container_name() -> str:
    """Share the disposable container handle with the opt-in restore drill."""
    return "eh-test-" + uuid4().hex


@pytest.fixture(scope="session")
def database(database_container_name: str):
    root = Path(__file__).resolve().parents[3]
    password = secrets.token_hex(24)
    container = subprocess.check_output(
        [
            "docker",
            "run",
            "-d",
            "--name",
            database_container_name,
            "-p",
            "127.0.0.1::5432",
            "-e",
            "POSTGRES_DB=eh_test",
            "-e",
            "POSTGRES_PASSWORD",
            "timescale/timescaledb:latest-pg17",
        ],
        env={**os.environ, "POSTGRES_PASSWORD": password},
        text=True,
    ).strip()
    try:
        binding = subprocess.check_output(["docker", "port", container, "5432/tcp"], text=True)
        host, port = binding.strip().split(":")
        assert host == "127.0.0.1" and port.isdigit()
        url = f"postgresql+psycopg://postgres:{password}@{host}:{port}/eh_test"
        engine = create_engine(url, hide_parameters=True)
        try:
            for attempt in range(100):
                try:
                    with engine.connect() as conn:
                        assert conn.scalar(text("SHOW server_version_num"))[:2] == "17"
                    break
                except OperationalError:
                    if attempt == 99:
                        raise
                    time.sleep(0.2)
            migrate = [sys.executable, "-m", "alembic", "-c", "apps/api/alembic.ini"]
            for args in (["upgrade", "head"], ["downgrade", "base"], ["upgrade", "head"]):
                subprocess.run(
                    [*migrate, *args], cwd=root, check=True, env={**os.environ, "DATABASE_URL": url}
                )
            yield engine
        finally:
            engine.dispose()
    finally:
        subprocess.run(["docker", "rm", "-fv", container], check=True, stdout=subprocess.DEVNULL)


@pytest.fixture
def mailbox() -> dict[str, str]:
    return {}


@pytest.fixture
def artifact_dir(tmp_path: Path) -> Path:
    directory = tmp_path / "artifacts"
    directory.mkdir()
    return directory


@pytest.fixture
def test_app(database: Engine, mailbox: dict[str, str], artifact_dir: Path):
    settings = replace(
        Settings.from_env(),
        database_url=database.url.render_as_string(hide_password=False),
        secret_key=secrets.token_hex(32),
        rp_id="localhost",
        origin="http://localhost:8080",
        telegram_client_id="123456",
        artifact_store="local",
        artifact_dir=str(artifact_dir),
    )
    app = create_app(settings=settings)
    app.state.send_verification = mailbox.__setitem__
    app.state.send_otp_email = lambda address, code, locale="ru": mailbox.__setitem__(
        address, code
    )
    return app


@pytest.fixture
def client(test_app: FastAPI):
    with TestClient(test_app) as http:
        yield http


@pytest.fixture
def signup(client: TestClient, mailbox: dict[str, str]):
    def create(name: str):
        address = f"{name}@example.org"
        credentials = {"email": address, "password": "test-account-passphrase"}
        prefix = "/api/v1/auth/email"
        assert client.post(f"{prefix}/start", json={"email": address}).status_code == 202
        assert client.post(f"{prefix}/login", json=credentials).status_code == 401
        proof = {"token": mailbox[address], "password": credentials["password"]}
        assert client.post(f"{prefix}/confirm", json=proof).status_code == 201
        assert client.post(f"{prefix}/confirm", json=proof).status_code == 401
        login = client.post(f"{prefix}/login", json=credentials)
        assert login.status_code == 200
        session = login.json()
        assert UUID(session["user_id"]).version == 7
        return session["user_id"], {"Authorization": "Bearer " + session["access_token"]}

    return create
