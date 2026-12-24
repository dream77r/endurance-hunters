"""Immutable, content-addressed archive of the original activity files.

The original bytes are compressed with zstd and addressed by their SHA-256, so a
repeated upload of the same file reuses one object. A read recomputes the digest:
storage corruption is an error, never silently truncated telemetry.
"""

from __future__ import annotations

import base64
import hashlib
import importlib
import os
from pathlib import Path
from typing import Any, Protocol
from uuid import uuid4

import zstandard

from endurance_api.core.config import Settings

MEDIA_SUFFIXES = {"fit", "gpx", "tcx"}
MAX_DECOMPRESSED = 64 << 20


class ArtifactIntegrityError(RuntimeError):
    """Stored bytes do not match the content address."""


def compress(data: bytes) -> bytes:
    return zstandard.ZstdCompressor(level=10, write_checksum=True).compress(data)


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def expand(blob: bytes, expected: str) -> bytes:
    try:
        data = zstandard.ZstdDecompressor().decompress(blob, max_output_size=MAX_DECOMPRESSED)
    except zstandard.ZstdError as exc:  # truncated or tampered frame
        raise ArtifactIntegrityError(f"unreadable zstd object: {exc}") from exc
    if not data or digest(data) != expected:
        raise ArtifactIntegrityError("content address mismatch")
    return data


class ArchiveStore(Protocol):
    backend: str

    def put(self, sha256: str, data: bytes, media_type: str) -> str: ...

    def get(self, key: str) -> bytes: ...


def key_sha(key: str) -> str:
    name = key.rsplit("/", 1)[-1]
    sha = name.split(".", 1)[0]
    if len(sha) != 64 or any(c not in "0123456789abcdef" for c in sha):
        raise ArtifactIntegrityError("storage key is not content addressed")
    return sha


class LocalArchiveStore:
    """A directory on a mounted volume; each key is published exactly once."""

    backend = "local"

    def __init__(self, root: str | Path) -> None:
        self.root = Path(root)
        self.root.mkdir(parents=True, exist_ok=True)

    def key(self, sha256: str, media_type: str) -> str:
        return f"{sha256[:2]}/{sha256[2:4]}/{sha256}.{media_type}.zst"

    def path(self, key: str) -> Path:
        return self.root / key

    def put(self, sha256: str, data: bytes, media_type: str) -> str:
        if media_type not in MEDIA_SUFFIXES or digest(data) != sha256:
            raise ArtifactIntegrityError("refusing to archive mismatched bytes")
        key = self.key(sha256, media_type)
        path = self.path(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        blob = compress(data)
        if self._publish(path, blob):
            return key
        self.get(key)
        return key

    def _publish(self, path: Path, blob: bytes) -> bool:
        """Write a private temp file, then link it under the final name.

        The final name only ever appears with complete bytes, so a concurrent
        writer that loses the race reads a whole frame instead of a partial one.
        """
        temporary = path.with_name(f".{path.name}.{uuid4().hex}.tmp")
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o440)
        try:
            with os.fdopen(fd, "wb") as handle:
                handle.write(blob)
                handle.flush()
                os.fsync(handle.fileno())
            try:
                os.link(temporary, path)
            except FileExistsError:
                return False
            return True
        finally:
            temporary.unlink(missing_ok=True)

    def get(self, key: str) -> bytes:
        path = self.path(key)
        try:
            blob = path.read_bytes()
        except FileNotFoundError as exc:
            raise ArtifactIntegrityError(f"missing artifact {key}") from exc
        return expand(blob, key_sha(key))


class S3ArchiveStore:
    """S3/MinIO behind an injected client; boto3 is imported only when configured."""

    backend = "s3"

    def __init__(
        self,
        *,
        bucket: str,
        prefix: str,
        client: Any,
    ) -> None:
        if not bucket:
            raise ValueError("S3_BUCKET is required for the s3 artifact store")
        self.bucket = bucket
        self.prefix = prefix.strip("/")
        self.client = client

    def key(self, sha256: str, media_type: str) -> str:
        parts = [self.prefix] if self.prefix else []
        parts += [sha256[:2], sha256[2:4], f"{sha256}.{media_type}.zst"]
        return "/".join(parts)

    def _exists(self, key: str) -> bool:
        try:
            self.client.head_object(Bucket=self.bucket, Key=key)
        except KeyError:
            return False
        except Exception as exc:  # boto3 ClientError without importing botocore
            if getattr(exc, "response", {}).get("Error", {}).get("Code") in {
                "404",
                "NoSuchKey",
                "NotFound",
            }:
                return False
            raise
        return True

    def put(self, sha256: str, data: bytes, media_type: str) -> str:
        if media_type not in MEDIA_SUFFIXES or digest(data) != sha256:
            raise ArtifactIntegrityError("refusing to archive mismatched bytes")
        key = self.key(sha256, media_type)
        if self._exists(key):
            self.get(key)
            return key
        blob = compress(data)
        try:
            # Conditional create: a concurrent writer cannot replace the object.
            self.client.put_object(
                Bucket=self.bucket,
                Key=key,
                Body=blob,
                ContentType="application/zstd",
                ChecksumSHA256=base64.b64encode(hashlib.sha256(blob).digest()).decode(),
                IfNoneMatch="*",
            )
        except Exception as exc:
            if not _precondition_failed(exc):
                raise
            self.get(key)
        return key

    def get(self, key: str) -> bytes:
        response = self.client.get_object(Bucket=self.bucket, Key=key)
        body = response["Body"]
        blob = body if isinstance(body, bytes) else body.read()
        return expand(bytes(blob), key_sha(key))


def _precondition_failed(exc: Exception) -> bool:
    """True for the S3 412 answer to ``If-None-Match: *`` without importing botocore."""
    response = getattr(exc, "response", None)
    code = response.get("Error", {}).get("Code") if isinstance(response, dict) else None
    return code in {"PreconditionFailed", "412"}


def build_archive_store(settings: Settings) -> ArchiveStore:
    if settings.artifact_store == "local":
        return LocalArchiveStore(settings.artifact_dir)
    if settings.artifact_store == "s3":
        boto3 = importlib.import_module("boto3")
        client = boto3.client(
            "s3",
            endpoint_url=settings.s3_endpoint_url or None,
            region_name=settings.s3_region,
            aws_access_key_id=settings.s3_access_key_id or None,
            aws_secret_access_key=settings.s3_secret_access_key or None,
        )
        return S3ArchiveStore(bucket=settings.s3_bucket, prefix=settings.s3_prefix, client=client)
    raise ValueError(f"unsupported STORAGE_BACKEND {settings.artifact_store!r}")
