#!/usr/bin/env bash
# Prepare the optional, loopback-only Open Wearables instance for this checkout.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
revision=99ee4e25572983a84455b962a33abf04d000b4fb
runtime=data/open-wearables-local
mkdir -p "$runtime"
if [[ ! -d data/open-wearables ]]; then
    temp=$(mktemp -d data/.wearables-source.XXXXXX)
    trap 'rm -rf -- "$temp"' EXIT
    curl --fail --silent --show-error --location \
        "https://codeload.github.com/the-momentum/open-wearables/tar.gz/$revision" -o "$temp/source.tar.gz"
    mkdir "$temp/src"
    tar -xzf "$temp/source.tar.gz" --strip-components=1 -C "$temp/src"
    mv -T "$temp/src" data/open-wearables
fi
if [[ ! -f "$runtime/.env" ]]; then
    python3 - <<'PY'
import os
import secrets
from pathlib import Path

env = {
    "ENVIRONMENT": "production",
    "ADMIN_EMAIL": "wearables-admin@example.org",
    "ADMIN_PASSWORD": secrets.token_urlsafe(32),
    "SECRET_KEY": secrets.token_urlsafe(48),
    "DB_PASSWORD": secrets.token_urlsafe(32),
    "DB_HOST": "db",
    "REDIS_HOST": "redis",
    "DO_NOT_TRACK": "1",
    "OUTGOING_WEBHOOKS_ENABLED": "false",
    "GARMIN_ACCEPT_WEBHOOKS_WITHOUT_TOKEN": "false",
    "OAUTH_REDIRECT_ALLOWLIST": "http://localhost:18080/settings",
    "FRONTEND_URL": "http://localhost:18300",
    "API_BASE_URL": "https://localhost:18443",
    "CORS_ORIGINS": '["http://localhost:18300"]',
    "WORKER_ROLES": "io,cpu",
}
path = Path("data/open-wearables-local/.env")
with os.fdopen(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), "w") as out:
    for key, value in env.items():
        print(f"{key}={value}", file=out)
PY
fi
compose=(docker compose --env-file "$runtime/.env" -f deploy/open-wearables.local.yml)
"${compose[@]}" build app dashboard
"${compose[@]}" up --no-build -d
for attempt in {1..30}; do
    if "${compose[@]}" cp gateway:/data/caddy/pki/authorities/local/root.crt "$runtime/ca.crt" 2>/dev/null; then
        break
    fi
    sleep 1
done
test -s "$runtime/ca.crt"
