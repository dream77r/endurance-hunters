from collections.abc import Iterator
from datetime import date
from io import BytesIO
from zipfile import ZIP_DEFLATED, ZipFile

import httpx
import pytest

from endurance_api.integrations import garmin_personal as garmin

FIT = b"\x0e" + bytes(7) + b".FIT" + bytes(4)
PATH = "/download-service/files/activity/123"


def archive(*entries: tuple[str, bytes]) -> bytes:
    buffer = BytesIO()
    with ZipFile(buffer, "w", ZIP_DEFLATED) as output:
        for name, data in entries:
            output.writestr(name, data)
    return buffer.getvalue()


def client_for(reply: httpx.Response) -> httpx.Client:
    def handle(request: httpx.Request) -> httpx.Response:
        if request.url.path == garmin.TOKEN_PATH:
            assert request.method == "POST"
            assert request.headers["Authorization"] == "ApiKey key"
            return httpx.Response(200, text="token")
        assert request.method == "GET" and request.url.path == PATH
        assert request.headers["Authorization"] == "Bearer token"
        return reply

    return httpx.Client(
        base_url=garmin.ORIGIN, transport=httpx.MockTransport(handle), follow_redirects=True
    )


@pytest.mark.parametrize("body", [FIT, archive(("123.FIT", FIT))])
def test_download(body: bytes) -> None:
    with client_for(httpx.Response(200, content=body)) as client:
        assert garmin.download_fit(client, "key", "123") == FIT


@pytest.mark.parametrize(
    "body",
    [
        b"",
        b"not a fit",
        FIT[:12],
        archive(("a.fit", FIT[:12])),
        b"garbage!.FIT",
        archive(("a.fit", b"garbage!.FIT")),
        b"\x0b" + FIT[1:],
        b"PK\x03\x04broken",
        archive(),
        archive(("a.fit", b"bad")),
        archive(("a.txt", FIT)),
        archive(("a.fit", FIT), ("b.fit", FIT)),
        archive(("a.fit", FIT), ("b.txt", b"extra")),
    ],
)
def test_invalid_download(body: bytes) -> None:
    with client_for(httpx.Response(200, content=body)) as client, pytest.raises(ValueError):
        garmin.download_fit(client, "key", "123")


@pytest.mark.parametrize("external_id", ["", "１２３", "1/2", "1\n", "-1"])
def test_invalid_id_before_auth(external_id: str) -> None:
    transport = httpx.MockTransport(lambda _: pytest.fail())
    with httpx.Client(transport=transport) as client, pytest.raises(ValueError):
        garmin.download_fit(client, "key", external_id)


def test_size_bounds(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(garmin, "MAX_FIT_BYTES", 256)

    def chunks() -> Iterator[bytes]:
        yield FIT
        yield bytes(256)
        pytest.fail("read past limit")

    for reply in [
        httpx.Response(200, headers={"Content-Length": "257"}, content=FIT),
        httpx.Response(200, content=chunks()),
        httpx.Response(200, content=archive(("a.fit", FIT + bytes(300)))),
    ]:
        with client_for(reply) as client, pytest.raises(ValueError):
            garmin.download_fit(client, "key", "123")
        assert reply.is_closed


def test_fetch_cache_and_refresh() -> None:
    auth: list[str] = []
    cache: dict[str, tuple[str, float]] = {}

    def handle(request: httpx.Request) -> httpx.Response:
        if request.url.path == garmin.TOKEN_PATH:
            auth.append("token")
            return httpx.Response(200, text=str(auth.count("token")))
        auth.append(request.headers["Authorization"])
        if request.url.path != PATH:
            return httpx.Response(200, json=[])
        return httpx.Response(401 if auth[-1] == "Bearer 1" else 200, content=FIT)

    with httpx.Client(base_url=garmin.ORIGIN, transport=httpx.MockTransport(handle)) as client:
        day = date(2026, 1, 1)
        garmin.fetch(client, "key", day, day, activities_only=True, token_cache=cache)
        for _ in range(2):
            assert garmin.download_fit(client, "key", "123", token_cache=cache) == FIT
    assert auth == ["token", "Bearer 1", "Bearer 1", "token", "Bearer 2", "Bearer 2"]


@pytest.mark.parametrize("status", [302, 404, 429])
def test_status(status: int) -> None:
    delays: list[int | None] = []
    reply = httpx.Response(
        status, headers={"Location": "/other"}, content=iter([b'{"retryInSeconds":42}'])
    )
    with client_for(reply) as client, pytest.raises(httpx.HTTPStatusError) as error:
        garmin.download_fit(client, "key", "123", on_rate_limit=delays.append)
    assert error.value.response.status_code == status
    assert reply.is_closed
    assert delays == ([42] if status == 429 else [])


def test_stop_and_pause_between_requests() -> None:
    with client_for(httpx.Response(200, content=FIT)) as client:
        stops = iter([False, True])
        with pytest.raises(garmin.GarminStopped):
            garmin.download_fit(client, "key", "123", stop_check=lambda: next(stops))
        pauses = iter([None, 30])
        with pytest.raises(garmin.GarminPaused) as error:
            garmin.download_fit(client, "key", "123", pause_check=lambda: next(pauses))
        assert error.value.retry_after == 30


@pytest.mark.parametrize("status", [307, 401, 429])
def test_auth_failures_without_cache(status: int) -> None:
    paths: list[str] = []
    delays: list[int | None] = []

    def handle(request: httpx.Request) -> httpx.Response:
        paths.append(request.url.path)
        if status == 401 and request.url.path == garmin.TOKEN_PATH:
            return httpx.Response(200, text="token")
        return httpx.Response(status, headers={"Location": "/other", "Retry-After": "17"})

    with (
        httpx.Client(
            base_url=garmin.ORIGIN, transport=httpx.MockTransport(handle), follow_redirects=True
        ) as client,
        pytest.raises(httpx.HTTPStatusError) as error,
    ):
        garmin.download_fit(client, "key", "123", on_rate_limit=delays.append)
    assert error.value.response.status_code == status
    assert paths == ([garmin.TOKEN_PATH, PATH] * 2 if status == 401 else [garmin.TOKEN_PATH])
    assert delays == ([17] if status == 429 else [])
