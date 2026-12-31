"""python3 scripts/public_referrals.py < caddy.jsonl

Print TSV (public path, source group, GET 200 count) for official hosts only.
Counts include bots and reloads, not unique visits. Referer can be spoofed
or omitted. Malformed records are skipped. No log collection or disk writes.
"""

import json
import re
import sys
from collections import Counter
from collections.abc import Iterable

HOSTS = {"endurance-hunters.org", "endurance-hunters.ru"}
PATHS = {
    prefix + path
    for prefix in ("", "/en")
    for path in (
        "/", "/library", "/privacy",
        "/ai", "/tools", "/workouts",
        "/guides", "/widgets", "/integrations",
        "/workouts/builder", "/tools/race-plan", "/tools/summary",
        "/tools/pace", "/tools/watts-per-kg", "/tools/triathlon",
        "/tools/tcx-to-gpx", "/tools/fit-converter", "/tools/gps-privacy",
        "/tools/workout-converter", "/tools/track-merge",
        "/tools/pace-converter", "/tools/race-predictor",
        "/tools/negative-split", "/tools/track-laps", "/tools/running-distance",
        "/tools/interval-training", "/tools/cycling-vam", "/tools/bike-gearing",
        "/tools/climb-gradient", "/tools/cycling-work", "/tools/average-speed",
        "/tools/ftp-percentage", "/tools/pool-lengths", "/tools/swim-css",
        "/tools/swim-send-off", "/tools/swim-pace", "/tools/finish-time",
        "/tools/cutoff-pace", "/tools/transition-time", "/tools/relay-time",
        "/guides/trainingpeaks-alternative", "/guides/intervals-icu-alternative",
        "/guides/strava-archive", "/guides/fit-gpx-tcx",
        "/guides/docker-self-host", "/guides/mcp-weekly-review",
        "/guides/chatgpt-claude-ai-coach", "/guides/10k-pacing",
        "/guides/marathon-pacing-330", "/guides/half-ironman-5h",
        "/guides/zwift-zwo", "/guides/compare-training-diaries", "/guides/race-day",
    )
}
SOURCES = {
    "internal": HOSTS,
    "search": {
        "google.com", "www.google.com", "www.google.ru", "google.ru",
        "yandex.ru", "ya.ru", "yandex.com", "www.bing.com", "bing.com",
        "duckduckgo.com", "search.brave.com",
    },
    "ai": {
        "chatgpt.com", "chat.openai.com", "claude.ai", "gemini.google.com",
        "perplexity.ai", "www.perplexity.ai", "copilot.microsoft.com",
    },
    "github": {"github.com"},
    "extensions": {
        "community.obsidian.md", "obsidian.md", "www.raycast.com", "raycast.com",
        "addons.mozilla.org", "microsoftedge.microsoft.com", "chromewebstore.google.com",
        "marketplace.visualstudio.com", "open-vsx.org", "registry.modelcontextprotocol.io",
    },
    "sport": {
        "strava.com", "www.strava.com", "connect.garmin.com", "intervals.icu",
        "forum.intervals.icu", "www.trainingpeaks.com", "app.trainingpeaks.com",
    },
}
# Match the complete authority. Ignore paths and queries, reject userinfo.
ORIGIN = re.compile(
    r"https?://([a-z0-9.-]+)(?::([0-9]{1,5}))?(?=[/?#]|$)", re.ASCII | re.I
)


def source(headers: object) -> str:
    if not isinstance(headers, dict):
        return "unknown"
    refs = headers.get("Referer", headers.get("referer"))
    if not isinstance(refs, list) or len(refs) != 1 or not isinstance(refs[0], str):
        return "unknown"
    match = ORIGIN.match(refs[0])
    if not match or (match[2] and int(match[2]) > 65535):
        return "unknown"
    host = match[1].lower()
    for group, allowed in SOURCES.items():
        if host in allowed:
            return group
    return "other"


def report(lines: Iterable[str | bytes]) -> Counter[tuple[str, str]]:
    counts = Counter()
    for line in lines:
        try:
            record = json.loads(line)
        except (ValueError, RecursionError):
            continue
        if not isinstance(record, dict) or record.get("status") != 200:
            continue
        request = record.get("request")
        if not isinstance(request, dict) or request.get("method") != "GET":
            continue
        host, uri = request.get("host"), request.get("uri")
        if not isinstance(host, str) or host.lower().removesuffix(":443") not in HOSTS:
            continue
        if isinstance(uri, str) and (path := uri.partition("?")[0]) in PATHS:
            counts[path, source(request.get("headers"))] += 1
    return counts


if __name__ == "__main__":
    for (path, group), count in sorted(report(sys.stdin.buffer).items()):
        print(path, group, count, sep="\t")
