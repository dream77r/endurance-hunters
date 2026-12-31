#!/usr/bin/env bash
# Validate the optional hub without a daemon, network, real domain or installation secrets.
set -euo pipefail
cd "$(dirname "$0")/.."
umask 077
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT

python3 - "$tmp" <<'PY'
import secrets
import sys
import uuid
from pathlib import Path

# Use the same variable expansion as the operator's separate .env.community.
overrides = {
    "POSTGRES_PASSWORD": secrets.token_hex(32),
    "SECRET_KEY": secrets.token_hex(32),
    "HTTP_PORT": "18081",
    "COMMUNITY_REVIEWERS": str(uuid.uuid4()),
    "COMMUNITY_URL": "https://unused.example.org",
    "COMMUNITY_DOMAIN": "club.example.org",
}
lines = []
for line in Path(".env.example").read_text().splitlines():
    name = line.partition("=")[0]
    lines.append(f"{name}={overrides[name]}" if name in overrides else line)
Path(sys.argv[1], "env").write_text("\n".join(lines) + "\n")
PY

isolated=(env -i "PATH=$PATH" "HOME=$tmp" "XDG_DATA_HOME=$tmp/data" "XDG_CONFIG_HOME=$tmp/config")
compose=("${isolated[@]}" docker compose --env-file "$tmp/env" -f docker-compose.yml)
"${compose[@]}" config --format json > "$tmp/diary.json"
"${compose[@]}" -f deploy/community.compose.yml config --format json > "$tmp/hub.json"
edge=("${isolated[@]}" COMMUNITY_DOMAIN=club.example.org caddy)
"${edge[@]}" validate --config deploy/community-edge.Caddyfile --adapter caddyfile
"${edge[@]}" adapt --config deploy/community-edge.Caddyfile --adapter caddyfile > "$tmp/edge.json"

python3 - "$tmp" <<'PY'
import json
import sys
from pathlib import Path

root = Path(sys.argv[1])
diary, hub, edge = (json.loads((root / f"{name}.json").read_text())
                    for name in ("diary", "hub", "edge"))
assert hub["name"] == "eh-community" and hub["name"] != diary["name"]
assert not ({v["name"] for v in hub["volumes"].values()}
            & {v["name"] for v in diary["volumes"].values()})
services = hub["services"]
assert set(services) == {"db", "api", "caddy", "community-edge"}
assert not services["db"].get("ports") and not services["api"].get("ports")
api = services["api"]["environment"]
assert api["COMMUNITY_HUB"] == api["COMMUNITY_EDGE"] == "true"
assert api["COMMUNITY_URL"] == "" and api["DEMO_MODE"] == "false"
assert api["COMMUNITY_REVIEWERS"] == diary["services"]["api"]["environment"]["COMMUNITY_REVIEWERS"]
assert api["COMMUNITY_REVIEWERS"]
assert "@db:5432/" in api["DATABASE_URL"] and api["STORAGE_BACKEND"] == "local"
assert api["WEBAUTHN_RP_ID"] == "club.example.org"
assert api["WEBAUTHN_ORIGIN"] == api["PUBLIC_ORIGIN"] == "https://club.example.org"
assert services["caddy"]["build"]["args"]["SERVICE_ORIGIN"] == api["PUBLIC_ORIGIN"]
port, = services["caddy"]["ports"]
assert (port["host_ip"], str(port["published"]), port["target"]) == ("127.0.0.1", "18081", 80)
gateway = services["community-edge"]
assert gateway["environment"]["COMMUNITY_DOMAIN"] == api["WEBAUTHN_RP_ID"]
assert {(int(p["published"]), p["target"]) for p in gateway["ports"]} == {(80, 80), (443, 443)}
assert any(v["target"] == "/etc/caddy/Caddyfile" and v["read_only"] for v in gateway["volumes"])

def nodes(value):
    if isinstance(value, dict):
        yield value
        for child in value.values():
            yield from nodes(child)
    elif isinstance(value, list):
        for child in value:
            yield from nodes(child)

config = list(nodes(edge))
assert any(n.get("host") == ["club.example.org"] for n in config)
assert any(n.get("max_size") == 8 * 1024**2 for n in config)
assert any(n.get("Cache-Control") == ["no-store"] for n in config)
proxies = {n["upstreams"][0]["dial"]: n for n in config if n.get("handler") == "reverse_proxy"}
assert set(proxies) == {"api:8000", "caddy:80"}
headers = proxies["api:8000"]["headers"]["request"]["set"]
assert headers.get("X-Eh-Community-Peer") == ["{http.request.remote.host}"]
print("Community Compose and TLS edge configuration passed")
PY
