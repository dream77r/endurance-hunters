# Endurance Hunters

**A calm, self-hosted training diary and season planner for running, cycling, swimming and triathlon.**

[![License: AGPL-3.0-only](https://img.shields.io/badge/license-AGPL--3.0--only-blue.svg)](LICENSE)
[![Live Demo](https://img.shields.io/badge/demo-endurance--hunters.org-16a34a.svg)](https://endurance-hunters.org)
[![Self-host RAM](https://img.shields.io/badge/self--host-%3C500%20MB%20RAM-0f172a.svg)](#try-it-locally)
[![MCP OAuth 2.1](https://img.shields.io/badge/AI%20Coach-MCP%20OAuth%202.1-7c3aed.svg)](#connect-your-ai-coach-via-mcp-claude-desktop--codex--cursor--opencode)
[![FIT Parser](https://img.shields.io/badge/Rust%20FIT-no%20Garmin%20SDK-ea580c.svg)](ARCHITECTURE.md)
[![Indexed on TensorBlock MCP Index](https://mcp-index.tensorblock.co/v1/servers/github-dream77r-endurance-hunters-3e68b1f6/badge.svg)](https://www.tensorblock.co/mcp/servers/github-dream77r-endurance-hunters-3e68b1f6)

**[Try Live Demo (no signup)](https://endurance-hunters.ru/en/)** · **[Русская версия (endurance-hunters.ru)](docs/ru/README.md)** · **[Self-host in 3 commands](#try-it-locally)** · **[Architecture](ARCHITECTURE.md)** · **[Contributing](CONTRIBUTING.md)**

## For athletes and coaches

[Calculators and TCX converter](https://endurance-hunters.ru/en/tools) · [12 indoor rides](https://endurance-hunters.ru/en/workouts) · [ZWO, MRC, ERG and ICS builder](https://endurance-hunters.ru/en/workouts/builder) · [Guides](https://endurance-hunters.ru/en/guides)

Try a [3:30 marathon plan](https://endurance-hunters.ru/en/tools/race-plan#marathon) with aid station stops. Print a table of arrival times for supporters or [make a PNG recap](https://endurance-hunters.ru/en/tools/summary) from numbers you enter. Neither task requires a diary or publishes the result.

Clubs can [embed a calculator](https://endurance-hunters.ru/en/widgets). See the [extensions and templates](https://endurance-hunters.ru/en/integrations) for other apps. [Join as an athlete, coach or developer](docs/community.md) or start with a [Python example](integrations/sdk/README.md).

---

### My Morning — decide what to do with today's workout in 10 seconds

Check whether sleep, heart rate variability (HRV) and resting heart rate are up to date, compare them with your **personal 30-day range**, log a 10-second check-in, and see today's session without chart noise. *Training suggestions do not replace medical advice.*

![Endurance Hunters — My Morning calm readiness view](docs/screenshots/my-morning-en.png)

<table>
  <tr>
    <td width="50%" valign="top">
      <strong>Calendar, Season Planner & Guardrails</strong><br />
      3 periodization axes, Experience × Goal navigator, Workout DSL, watch compatibility matrix (Garmin, Wahoo, COROS, Suunto, Apple Watch), and automatic load-jump checks (&gt;12%/week).
      <br /><br />
      <img src="docs/screenshots/calendar-en.png" alt="Endurance Hunters — Calendar and season planner" />
    </td>
    <td width="50%" valign="top">
      <strong>Trends & Pro Analytics (separated from the first screen)</strong><br />
      Pure Rust 1 Hz physiology: 13-window MMP, Coggan 7 power zones, Friel 5 HR zones, W'bal, aerobic decoupling, Durability, EF trend, and dated thresholds (FTP, LTHR, Pace, CSS).
      <br /><br />
      <img src="docs/screenshots/analytics-en.png" alt="Endurance Hunters — Trends and Pro Analytics" />
    </td>
  </tr>
</table>

Live beta: **[English](https://endurance-hunters.ru/en/)** · **[endurance-hunters.ru](https://endurance-hunters.ru)** (RU). Import `.fit`, `.gpx` or `.tcx` files, chat with the built-in AI coach (with RU/EN voice dictation), connect your own AI coach over **MCP**, or share plan discipline in a private **Training Pod** of 2–6 athletes.

---

## Try it locally

Install Docker Engine with Compose. In a fresh checkout, run `cp .env.example .env` at the repository root. Keep any existing `.env` file.

1. Run `openssl rand -hex 32` twice. Set `SECRET_KEY` and `POSTGRES_PASSWORD` in `.env` to the two different values. Compose fills in the password in the supplied `DATABASE_URL` template. If you already have a database, keep its existing credentials and ensure any custom URL matches them.
2. Set `DEMO_MODE=true` to try it without email. Guest sign-in creates a shared, read-only sample profile on first use. Keep personal data out of this profile.
3. Run `docker compose up -d --build`. Wait until `curl -fsS http://localhost:8080/api/v1/public/status` returns `{"demo_enabled":true}`. Open the [diary](http://localhost:8080), select EN and try the demo. Check the date of the readings, find today's session and expand the recovery details.

### Start your own diary

For passwordless email sign-in (6-digit code, 30-day session), configure **either**:
- **Resend HTTPS API** (port 443, works even when hosts block outbound SMTP): `RESEND_API_KEY` and `RESEND_FROM`; or
- **SMTP with STARTTLS**: `SMTP_HOST`, `SMTP_PORT` (`587`), and `SMTP_FROM` (plus `SMTP_USER` and `SMTP_PASSWORD` if required).

For a private installation, set `DEMO_MODE=false`. Apply changes with `docker compose up -d`, sign out of the demo, and sign in with the 6-digit code from your email (or Telegram Login).

Connect a daily data source or upload an activity file in Settings. A workout file alone does not supply sleep data. Add a session in Calendar and open Today. Personal ranges need at least 14 comparable days in the previous 30.

HTTP binds to `127.0.0.1`. For remote access configure HTTPS and the service origins as described in the [deployment guide](ARCHITECTURE.md). Waitlist submissions stay in this installation's database. [Example HTTPS proxy with request limits](deploy/nginx-pilot.conf.example) for nginx at the public edge.

The server administrator can see registered email addresses, AI providers and models, request counts, token usage and limits in `/dream`, including usage with personal API keys. Set `ADMIN_USER_ID` explicitly. If it is empty, the server uses `GARMIN_PERSONAL_OWNER_ID` when configured.

### Connect your AI coach via MCP (Claude Desktop / Codex / Cursor / OpenCode)

[Hosted diary setup](https://endurance-hunters.ru/en/ai) · [Eleven skills and 23 calculators](integrations/TOOLS.md)

Calculate pace, watts per kilogram and triathlon splits from numbers in chat. Install the three skills in your project and choose your client when prompted.

```sh
npx skills@1.12.2 add dream77r/endurance-hunters --skill running-pace watts-per-kg triathlon-splits
```

For a self-hosted diary, follow these steps.


1. Set `PUBLIC_ORIGIN=https://your-domain.example` (or `http://localhost:8080` locally) in `.env`.
2. Open **Settings → AI Coach Starter Kit** in the web UI.
3. Paste `https://your-domain.example/api/mcp` into your MCP client and approve the OAuth 2.1 PKCE consent screen.

Your AI coach can read your state window, full season & mesoblocks, training history, and submit **whole-week drafts (`plan_week`)** or **single-session edits (`edit_workout`)** — all checked by physiological guardrails and applied or reverted in one click.

---

## Key features in v0.1

- **My Morning (Noise-Free State Window):** blends planned vs. actual load, sleep/HRV/RHR against your personal 30-day range, daily stress, and a 10-second check-in into one calm verdict. Multi-series PMC/MMP/decoupling charts live separately under **Trends → Pro Analytics**.
- **Multi-Device Ingestion & Deduplication:** `.fit`/`.gpx`/`.tcx` batch upload, Strava ZIP archive import, `Intervals.icu` bridge, triathlon `Swim/T1/Bike/T2/Run` without double-counting, and automatic cross-device duplicate merging with manual unmerge.
- **Cycle Planner & Sports-Science Navigator:** 3 independent periodization axes, Experience × Goal navigator (`en`/`ru`), dated threshold versioning (`FTP`, running/cycling `CP`, `CSS`, threshold pace/HR), Workout DSL, Watch Compatibility Matrix (e.g., Wahoo dual-target warnings, Garmin swim rest handling), and `.fit`/`.zwo`/`.erg`/`.mrc`/`.ics` export.
- **Built-in AI Coach & Voice Dictation:** chat directly inside the app with formatted Markdown replies (tables, workout lists, inline DSL), live RU/EN voice dictation, and guardrail-checked plan proposals you approve or reject in one click.
- **Training Pods (2–6 athletes) & Honest Clubs:** invite-only pods tracking daily plan adherence (rest days count as completed discipline) + clubs, 4 fair challenge modes, `/c/:slug` prize challenges with `require_device_file` anti-cheat, Rust GPS privacy-zone clipping, and strict diary/public-card isolation.
- **Coach Workspace:** co-coach roles (`head`, `running`, `cycling`, `swimming`, `strength`, `assistant`), opt-in health diary permission with instant `403` revocation, post-workout micro-surveys, and verified coach showcase.

## Honest positioning & v0.1 limitations

Endurance Hunters is **not** a Strava clone and not a 1:1 replacement for every mature tool. Choose what fits your workflow best:

- **Pick Endurance Hunters** if you want an AGPL-3.0 self-hosted stack (`<500 MB RAM`), a calm noise-free morning decision screen, pure Rust 1 Hz physiology with zero proprietary Garmin FIT SDK, training-load guardrails (`>12%/week` jump check, beginner blocks), free OAuth 2.1 MCP for your own AI coach, and multi-coach workspaces / Training Pods with zero per-athlete fees.
- **Pick another tool** if you need an indoor ANT+/BLE trainer controller and CdA aero modeling (**GoldenCheetah**), 1,200+ cloud integrations and custom JS charts today (**Intervals.icu**), a native mobile recorder with component-level gear wear (**Endurain**), or running race-time predictions (**Runalyze**).
- **Current v0.1 boundaries:** web PWA only (no native mobile app yet), no gear-wear tracking. [Race prediction](https://endurance-hunters.ru/en/tools/race-predictor) uses a result you supply. One-click vendor OAuth relays for Wahoo/COROS/Oura/WHOOP belong to the upcoming hosted Cloud (`/ee`); self-host uses file imports, the Intervals.icu bridge, and personal Garmin sync.

---

## Open-Core model (honest boundary)

Everything athletic, coaching, planning, social, and MCP/BYOK AI is **100% open source under `AGPL-3.0-only`** (`LICENSE`, dual-licensing preserved via `CLA.md`) with **no artificial limits** on athletes, workouts, or coaches.

Our hosted Cloud (`/ee`, proprietary extension plugged strictly via `ExtensionRegistry`) will fund development through managed convenience:
- Hosted Cloud Beta (no Docker or server maintenance)
- 1-click vendor OAuth relay (Garmin, Wahoo, COROS, Oura, WHOOP)
- Built-in managed AI coach subscriptions (for individual athletes and for coaches managing rosters)
- Agent billing & payouts for human coaches

### Shared community and compatible forks

Running or upgrading a diary needs no community account. A server operator can enable a shared league with `COMMUNITY_HUB=true`. On each independent diary, including a fork, set `COMMUNITY_URL=https://endurance-hunters.org` to that server's actual HTTPS origin and restart the API. Leave both settings at their defaults to stay local. Use a different database and signing secret for each installation.

1. Sign in on the hub, open **Community** (`/community`) and choose a public alias. This creates a separate sports profile.
2. On your own installation open **Community**, name the connection and request a code. Enter the code on the hub under connected devices. Confirm only requests you started. Finish connecting in the diary.
3. Join the weekly 5 km run or follow a challenge invitation. Choose a workout and review the day, sport and distance before sending. You can withdraw a result on the hub even when the original computer is offline. After the finish, members have two more calendar days in the event time zone to send results for eligible workouts.
4. Join a club, schedule a group session as its organizer or reserve a spot. Any member of the open club can see the meeting point. Club and global statistics have separate visibility controls.
5. Search the diary for a running or cycling segment. Applying for an official time requires separate consent to send the matched GPS interval. The hub calculates elapsed time. A reviewer must independently verify the source and time before it appears in the standings.
6. In Stats and awards, choose an earned badge and select Share. Sign the image if you like, preview the post or story and download the PNG. Browsers with file sharing can also open the system share sheet. Images are composed locally without a profile name, GPS or other participants’ data. Withdrawing a result does not remove copies you posted elsewhere.

All compatible clients can use the same scoring rules without a subscription, a vendor key, usage tracking or proprietary extensions. Unlinking a diary keeps membership and past results. Use the result's withdrawal control to remove a contribution. See [the API and privacy model](ARCHITECTURE.md#community-protocol-v1).

#### Running a dedicated community hub

Point a dedicated DNS name at the host. The bundled Caddy edge needs free TCP ports 80 and 443 and direct access to the client's network address for rate limiting. On a host with an existing TLS proxy, use the base stack with `COMMUNITY_HUB=true`, a separate Compose project and rate limits on that proxy.

Copy `.env.example` to a separate `.env.community`. Set `COMMUNITY_DOMAIN` to a DNS name without scheme or path, and `HTTP_PORT` to an unused loopback port such as `18081`. Generate fresh, independent values for `SECRET_KEY` and `POSTGRES_PASSWORD` with separate calls to `openssl rand -hex 32`. Keep the example's `DATABASE_URL` expression. Configure sign-in, for example email as described above. From a shell free of exported diary settings, run the following from the repository root.

```bash
docker compose --env-file .env.community -p eh-community \
  -f docker-compose.yml -f deploy/community.compose.yml config --quiet
docker compose --env-file .env.community -p eh-community \
  -f docker-compose.yml -f deploy/community.compose.yml up -d --build
```

Check `/api/v1/health` over HTTPS and expect 401 at `/api/v1/community-hub/account` without login. Register the reviewers, create their community profiles and set `COMMUNITY_REVIEWERS` to a comma-separated list of their hub **account** UUIDs from `GET /api/v1/profile` (`id`). Re-run the start command. An empty list disables adjudication. Reviewers define courses on the hub and cannot decide their own cases. Set only `COMMUNITY_URL` in each diary and recreate its API container. Test pairing, participation and withdrawal across installations. Back up the database before updates. Downgrading migrations discards community data.

---

## Local development & verification

```bash
uv sync
uv run maturin develop --manifest-path crates/endurance-core/Cargo.toml
(cd apps/web && corepack pnpm install --frozen-lockfile)
./scripts/verify.sh
```

`./scripts/verify.sh` runs Rust (`cargo test`, `cargo clippy -D warnings`), Python (`ruff`, `pyright`, `pytest` against ephemeral PostgreSQL 17 + TimescaleDB), and Web (`tsc --noEmit`, `vitest`).

Browser E2E smoke tests use Playwright with mocked API responses: `(cd apps/web && corepack pnpm exec playwright install chromium)` once, then `(cd apps/web && corepack pnpm test:e2e)`.

## Third-party software & contacts

See the [dependency license inventory](DEPENDENCY-LICENSES.tsv) for the versions in the Rust, Python and web lockfiles, including development tools and platform variants. It records package metadata. The [JetBrains Mono license](apps/web/public/fonts/jetbrains-mono/OFL.txt) ships with the web fonts.

Container images are fetched separately. [TimescaleDB](https://github.com/timescale/timescaledb/blob/main/LICENSE) includes components under different licenses. The optional cloud profile uses `redis:7-alpine`. [Redis terms](https://redis.io/legal/licenses/) differ between 7.2 and 7.4. Check the actual image versions and licenses before redistributing containers.

General questions and CLA — [hello@endurance-hunters.org](mailto:hello@endurance-hunters.org) · [privacy@endurance-hunters.org](mailto:privacy@endurance-hunters.org) · [security@endurance-hunters.org](mailto:security@endurance-hunters.org) · [Security policy](SECURITY.md) · [CLA](CLA.md)
