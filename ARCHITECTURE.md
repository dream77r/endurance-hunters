# ARCHITECTURE.md — Endurance Hunters

[Русская версия (полный технический справочник)](docs/ru/ARCHITECTURE.md)

Open-Core monorepo for endurance sports (running, triathlon, cycling, swimming).
The open core is licensed under **AGPL-3.0-only** (`LICENSE`, with dual-licensing preserved via [CLA.md](CLA.md)). Proprietary cloud extensions live strictly in `/ee` and plug in through `ExtensionRegistry`; the AGPL core never imports `/ee`.

## 1. Repository layout

```text
endurance-hunters/
├── apps/
│   ├── web/                     React 19 + TypeScript + Vite PWA (static files behind Caddy)
│   └── api/                     Python 3.13 + FastAPI (single API process + SKIP LOCKED worker)
│       └── endurance_api/
│           ├── main.py          FastAPI app, /api/v1/* + /api/mcp + OAuth 2.1 discovery
│           ├── core/            config, DB, security, ExtensionRegistry ports
│           ├── models/          users, coaching ACL, activities, wellness, planning, social, pods, tokens
│           ├── routers/         REST + OAuth 2.1 PKCE endpoints
│           ├── mcp_server/      HTTP & stdio Model Context Protocol server
│           ├── integrations/    Open Wearables adapter, Garmin personal & reports
│           ├── services/        ingestion, dedup, state window, planning, guardrails, challenges, AI proposals
│           └── seed_demo.py     Idempotent demo athlete & Training Pod seeder
├── crates/
│   └── endurance-core/          Pure Rust + PyO3 (abi3-py313), built as endurance_core.so
├── deploy/                      Caddyfile, multi-stage Dockerfiles, read-only CI template
├── scripts/verify.sh            Unified verification gate (Rust + Python + Web)
└── docker-compose.yml           db (TimescaleDB PG17) + api + caddy; optional redis in cloud profile
```

## 2. Data flow & core boundaries

- **Rust Core (`crates/endurance-core`):** pure deterministic functions only (no DB, HTTP, filesystem, clocks, or randomness). Handles `.fit`/`.gpx`/`.tcx` decoding and `.fit` workout encoding via `muktihari/rustyfit` (`BSD-3-Clause`, zero proprietary Garmin FIT SDK), GPS privacy-zone clipping, 1 Hz physiology (`TSS`/`rTSS`/`sTSS`/`hrTSS`, `CTL/ATL/TSB`, `MMP`, `W'_bal`, decoupling, `Durability`), and `.zwo`/`.erg`/`.mrc`/`.ics` exports. Missing sensor readings stay `None`, never `0`.
- **Python API (`apps/api`):** owns PostgreSQL 17 + TimescaleDB transactions (UUIDv7 primary keys, 1 Hz hypertables, `SELECT ... FOR UPDATE SKIP LOCKED` queue with no required Redis), Argon2id / Passkey (WebAuthn) / Telegram OIDC auth, co-coach ACLs with row-locked instant revocation, and the OAuth 2.1 MCP gateway.
- **Web PWA (`apps/web`):** static Vite build served by Caddy; bilingual (`en`/`ru`) editorial UI with a calm noise-free morning view and separate Pro Analytics charts.

### Public HTML and private sessions

`corepack pnpm build` in `apps/web` renders the landing, library, tools, widgets, indoor workouts, workout builder, guides, extensions, AI connection guide and privacy policy in Russian and English from the local React components and translations. The build reads no training data. Caddy serves these 106 documents, static assets and an explicit list of SPA routes. Unknown paths return 404. API authorization remains independent of crawler instructions. Shared challenge and coach pages use the unindexed shell.

The new routes live in `apps/web/src/resources.ts`. When adding a page, also update the Caddy allowlist and the permitted paths in `scripts/public_referrals.py`. This optional script reads existing JSON access logs on stdin. It only prints public paths, source groups and counts of successful GET requests, including bots and reloads. It does not enable logging.

Calculations, PNG recaps and workout exports run in the browser. Embeds use a sandboxed `iframe srcdoc` with a local script and no network permissions. The diary still denies framing. Race example links carry only a preset name after the `#` sign.

The MCP server filters tool discovery by scope and checks access again on invocation. Wellness details and existing plan entries in previews each require their own read permission.

Self-hosted builds default to `noindex` with no sitemap. Set the build argument `VITE_PUBLIC_ORIGIN` only for a public site (bare HTTPS origin, no trailing slash). Compose passes it through from the environment. Rebuild to change the origin. The sitemap lists only those 106 public URLs. The wildcard rule permits search crawlers on public pages and the separate GPTBot rule opts out of training. Run `node scripts/check-public.mjs` from `apps/web` with the same environment and Caddy on PATH to check local HTTP responses.

For the official service origins only, the Docker build defaults to the public .ru domain independently of the OAuth issuer.

### Local sports calculations

The public web lab owns the pure twenty-calculator engine in
`apps/web/src/tools/lab/engine.ts`. The distribution builder copies that file,
its type catalog and the shared numeric adapter into the BB distribution and
both Codex skills packages. The adapter keeps the three original BB tools and
maps web units and bounds to the other twenty. Run plugin checks **in the
exported directory** as described in `integrations/README.md`. The source
directory `integrations/bb` is a template and receives the engine at export.

BB registers typed tools. The standalone CLI reads one JSON object from stdin.
The optional local stdio MCP server only exposes calculator tools. None of these
paths contacts the hosted MCP service or reads credentials. Links contain only
a fixed locale and public route. Users can paste numeric intervals into the
browser editor and explicitly export a file. The hosted diary keeps its
separate OAuth scope and authorization flow.

## 3. Open-Core boundary (`ExtensionRegistry`)

| Port (`core/extensions.py`) | Purpose | Self-host default |
| :--- | :--- | :--- |
| `OAuthRelayPort` | 1-click vendor OAuth relay (Garmin, Wahoo, COROS, Oura, WHOOP) | `None` (file import, Intervals.icu bridge, own keys) |
| `BillingAndPayoutPort` | Subscriptions & agent payouts to coaches | `None` (off-platform billing) |
| `ManagedAICoachPort` | Built-in managed AI coach | `None` (own model / external MCP) |
| `GlobalAntiCheatPort` | Global league anti-cheat | `None` (local club rules) |
| `coach_limit` | Optional per-user server token allowance, applied before quota checks | Server default |

## 4. Docker memory budget (< 500 MB RAM; ~195 MB measured at idle)

- `db` (`timescale/timescaledb:latest-pg17`): `mem_limit: 256m`, `shared_buffers=128MB`
- `api` (`deploy/Dockerfile.api`): `mem_limit: 176m`
- `caddy` (`deploy/Dockerfile.web`): `mem_limit: 48m` (bound to `127.0.0.1:${HTTP_PORT:-8080}`; put a host HTTPS reverse proxy in front for production)
- `redis` (`profiles: ["cloud"]`): `mem_limit: 64m` (not started in self-host)

## 5. Key domain modules (migrations `0001`–`0048`)

- **AI Coach Threads & History Search (`0042`):** groups `ai_coach_messages` into persistent per-owner `ai_coach_threads` (`title`, `created_at`, `updated_at`, `archived_at`). `POST /api/v1/ai/coach/chat` creates a new thread when `thread_id` is omitted and appends to the existing active thread otherwise; `GET /api/v1/ai/coach/threads` lists active threads with counts and previews; `GET /api/v1/ai/coach/messages` supports `thread_id`, `limit` (default 200, max 500) and `before_id` pagination. Starting a new chat in the UI never deletes server history; `DELETE /api/v1/ai/coach/threads/{id}`, `POST /api/v1/ai/coach/threads/{id}/archive` and `DELETE /api/v1/ai/coach/messages` perform soft-archiving (`archived_at`) so rows stay in PostgreSQL until the owning user account is deleted (`ON DELETE CASCADE`). The coach tool `search_coach_history` lets the assistant recall context across past active and archived threads for the same owner.

- **Intervals.icu connection (`0035`)** stores one encrypted OAuth bearer token or API key plus athlete ID per owner; the same saved connection is reused for history/wellness/calendar import and for sending workouts to the watch. OAuth uses the authorization-code flow (`POST /integrations/intervals/oauth/start`, signed 15-minute state, public callback at `/integrations/intervals/oauth/callback`, server-side code exchange with `INTERVALS_CLIENT_ID`/`INTERVALS_CLIENT_SECRET`, scopes `ACTIVITY:WRITE,WELLNESS:READ,CALENDAR:WRITE,SETTINGS:READ`, revocation on disconnect). Without OAuth env credentials the settings card falls back to a saved API key. The card shows the connected state, supports a 30-day refresh, reconnect, edit and disconnect. Tokens and keys are never echoed or logged.

- **Ingestion & Deduplication:** raw originals archived first with `sha256` + zstd (`local` or `s3`); cross-device duplicate merging (`±180s` start, same sport, `±5%` duration) with manual unmerge; triathlon stored as 5 ordered stages (`Swim`, `T1`, `Bike`, `T2`, `Run`) without double-counting weekly volume; `strava_api` imports remain private.
- **Wellness & My Morning:** multi-device source priority merging (watches + rings + bands), personal 30-day ranges (10th–90th percentile once ≥14 comparable days exist), daytime stress, and 10-second subjective check-ins.
- **Garmin Connect direct delivery (`0034`)** stores a per-athlete Garmin Connect token encrypted with `GARMIN_VAULT_KEY`. Athletes can sign in with their Garmin email/password (including an in-memory MFA challenge, 10-minute TTL, password used once and discarded) or paste an existing Garmin Connect token. The private `workout-service` API uploads Workout DSL converted to Garmin workout JSON and schedules it on the workout date; repeats, time/distance steps, power/pace/HR targets (cycling watts use canonical `power.zone` target ID 2) and swim secondary pace targets are supported, while strength sessions are skipped. When direct delivery is connected, calendar entries, AI proposal applies, availability changes and plan/undo edits automatically push added or changed planned workouts and remove cancelled ones (best-effort, logged on failure); the explicit week/device actions remain available. Delivery receipts make resending unchanged workouts a no-op; changing a workout or its date cleans up the old Garmin calendar entry and template, reading Garmin's `workoutScheduleId` receipt. Tokens refresh through Garmin's DI token endpoint and are never logged or returned. A clicked Garmin calendar card loads the scheduled workout details for that day from Garmin Connect (`GET /integrations/garmin/calendar/workouts?day=…`). Intervals.icu and FIT export remain fallback paths.
- **Garmin calendar (`0033`)** uses a separate subscription for the enabled personal athlete. The API encrypts the Garmin Connect export URL with the existing vault key and keeps the next 30 days of dates and titles. The owner sees read-only events on the week and morning screens. Both API responses return only additional Garmin events in `garmin_events`. Each visible local workout (including Intervals.icu imports) consumes one event on the same date with the same full title, ignoring case and whitespace differences. The week uses the selected season excluding skipped entries. Morning uses planned sessions across seasons. Matching leaves the snapshot intact. The existing worker refreshes the feed every six hours. A failed refresh preserves the last successful calendar. Disconnecting removes the local subscription and its events. Revoke the published link in Garmin Connect to end access elsewhere. Sending local planned workouts back to Garmin is automatic when direct Garmin Connect delivery is connected, with FIT export and Intervals.icu remaining fallback actions.
- **Garmin FIT details (0038)**. With automatic sync enabled, a saved-key sync queues missing recordings by source link and key version. A separate worker claims one job per tick. It checks the start time and stores timed power, heart rate, speed and altitude on the existing private activity. Original files and coordinates are discarded. Failures leave summaries intact. HTTP 429 pauses all Garmin Personal schedules for that athlete.
- **Pro Analytics & Data Hygiene (`0039`):** Pure deterministic Rust core functions (`compute_mmp_curve` for 13 extended windows `1s–90m`, `compute_power_zones_7` Coggan FTP zones, `compute_hr_zones_5` Friel LTHR / `%HRmax`, `compute_ef_trend` 4w vs 12w median + personal IQR band, and `estimate_ftp_tte` Allen & Coggan / Monod & Scherrer open estimates) back `/api/v1/activities/summary/power-peaks`, `/summary/zones`, `/summary/ef-trend`, and `/summary/ftp-estimate`. Activities support `exclude_from_analytics` (`PATCH /activities/{id}/analytics`) and non-destructive recalculation against current thresholds (`POST /activities/{id}/recalculate`), while `threshold_versions` adds `max_hr_bpm`, `tte_sec`, `weight_kg`, `source`, and `basis` for dated manual confirmation.
- **Garmin Personal background sync (`0036`)** runs activity polling and full wellness refresh in separate non-blocking loops that stop cooperatively on shutdown and check the persisted 429 pause before every HTTP request. Activities are polled every 15 minutes (usually one activity-list request, paginated above 100 entries), full wellness summaries (sleep, daily summary, HRV) refresh every six hours, and detailed daily health reports run once a day without repeating the activity-list request. Both loops check due schedules every 30 seconds; `activity_synced_through` / `full_synced_through` cursors catch up missed days in 20-day chunks without dropping older dates, and missed detailed days are replayed up to 7 per run. The bearer token is cached in process memory up to its JWT expiry (one-minute refresh margin) and token exchange is single-flight across threads. Any 429 (including a manual sync with the saved key or a partial detailed report) postpones both schedules and detailed reports from the response time using `Retry-After` (seconds or HTTP-date) or Garmin's `retryInSeconds` (long delays preserved), falling back to one hour when no delay is supplied; the persisted pause also rejects manual syncs with the saved key. PostgreSQL row locks serialize schedule claims; `garmin_keys` stores `next_activity_sync`, cursors, `rate_limited_until` and `key_version`, so a late response for an old replaced/deleted key cannot pause or disable the new key.
- **Planning & Guardrails (`0041`):** 3 independent periodization axes, Experience × Goal sports-science navigator (`en`/`ru`), curated bilingual workout template catalog (`GET /api/v1/methodology/templates`, with beginner level cautions and CP/FTP/pace/CSS tests), dated `ThresholdVersion` history including per-sport LTHR/max HR (`running`/`cycling`/`swimming`), per-sport default target preferences on `users.target_preferences` (`PATCH /api/v1/profile`), Workout DSL (sport-specific Z1–Z5 zone curves for cycling CP/FTP, running pace/CP, swimming CSS and LTHR; explicit watt ranges like `150-170W` stay exact in planning, Garmin JSON and FIT targets), Watch Compatibility Matrix, beginner guardrails (blocking block/Norwegian double threshold and unapproved `>12%` weekly load jumps), and atomic `PlanRevisionSnapshot` (`Diff & Undo`).
- **Social, Clubs & Training Pods (`0018`):** strict schema separation between private health diary and public cards (Rust GPS clipping), 4 fair challenge modes + `/c/:slug` reward challenges with `require_device_file`, and invite-only **Training Pods (2–6 athletes)** tracking daily plan adherence (including rest days) with zero exposure of sleep/HRV/stress/GPS/email.
- **Diary challenges (`0050`)** live on the diary server. `/api/v1/challenges` lists the athlete’s challenges and current challenges in their diary clubs. Only the owner can access a personal challenge. Opening it to friends is a one-way transition. An authenticated visitor with the random challenge ID can preview the goal and join without club membership. Members see individual scores or a team total. Only club challenges can appear on public pages. Group scores exclude private and blocked activities.
- **Diary challenge management (`0051`).** Only joined participants in a group or club challenge can read its daily contributions. The table shows the day and total in challenge units, including raw step counts for cumulative step goals and flags for manual corrections. Threshold goals disclose only whether the day qualified. A participant may set an optional nickname on their own challenge entry. The public page, invite preview and hub never receive this table or its nicknames.
- **Seasonal active-days pilot (`0053`).** `active_days` is a separate minimal mode: one point per local date with an eligible canonical activity, regardless of duration or number of sessions; the legacy `workouts` count is unchanged. Optional `challenge_levels` and one-time `challenge_awards` (unique per challenge, athlete and level) power 3/5/7-day digital tiers; credited progress, totals and ties cap at the target/top tier while real dates stay in personal history. Migration `0054` adds an explicit `pilot_key = 'ritm_2027'` marker so a custom active-days challenge is not presented as the seasonal pilot. The `rhythm-pilot` service prepares the 1–10 January 2027 challenge only by explicit dry-run/apply, checks the challenge timezone start date and returns an existing pilot read-only; invitation renderers share one data structure for email HTML/text, Telegram and in-app preview without sending, and owner metrics count entries and days rather than views.
- Only the creator may rename or delete a diary challenge. Joining, editing, reward issuance and deletion share the challenge lock. Other entrants lock the dates and targets. Issued rewards also prevent deletion. Deleting a challenge cascades to its entries and marks, preserving original diary data.
- **Scoring and display.** An eligible activity can count independently in several challenges. Daily goals use one prioritized reading per date or a participant’s override for that challenge. Sleep and daily step goals count qualifying dates. Only the athlete sees the raw sleep duration or raw step count of a threshold goal. The browser combines diary summaries with the linked community dashboard for the challenge list and Today. The three pins are local to the browser and account. Hub contributions still require explicit consent.
- **MCP AI Gateway (`0006`, `0019`):** SHA-256 scoped tokens (`read:*`, `propose:plan`), OAuth 2.1 PKCE (`PUBLIC_ORIGIN` / `OAUTH_ISSUER`), HTTP & stdio MCP exposing state window, training history, full season/mesoblock overview (`get_methodology_guide`), and guardrailed `propose_plan_diff` (`shift_plan`, `add_workout`, `edit_workout`, and atomic week batches `plan_week`).
- **Private Athlete Facts (`0022`):** owner-scoped `athlete_facts` CRUD at `/api/v1/athlete-facts` (settings editor, ru/en); only active facts of the token owner are projected into `get_state_window` and `get_methodology_guide`, never into clubs, pods, challenges or public cards.
- **Condition Tags & RPE (`0023`):** normalized condition tags on morning check-ins and activities, optional session `rpe` (1–10, `None` when absent) and `interval_rpe` marks via `PATCH /api/v1/activities/{id}/context`; projected to `get_state_window`/`get_training_history`, kept out of public cards and Training Pods.

- **Verification & Demo Seed:** `endurance_api.seed_demo` seeds a realistic athlete (30 days of sleep/HRV/stress, season + mesoblocks, activities, Training Pod `DEMO2026`). With opt-in `DEMO_MODE=true`, `GET /api/v1/public/status` exposes `demo_enabled: true` and `POST /api/v1/auth/demo` issues a live demo session; `POST /api/v1/waitlist` (`0020_cloud_waitlist.py`) stores Cloud v0.2 early-access signups idempotently without enumerating prior rows.

## 6. Verification & Demo Seed

```bash
uv sync
uv run maturin develop --manifest-path crates/endurance-core/Cargo.toml
(cd apps/web && corepack pnpm install --frozen-lockfile)
./scripts/verify.sh
# Optional realistic demo athlete & Training Pod (DEMO2026):
docker compose exec api .venv/bin/python -m endurance_api.seed_demo
```

## Community protocol v1

The opt-in hub is an ordinary AGPL deployment. It accepts the same community facts from a hosted diary or a fork. Migration `0044` adds schema `community`. The only foreign key into the diary is the profile's owner in `public.users`. Standings never query diary tables. Migration `0045` adds local `community_links` and `community_outbox`. This is logical separation in the API. Use a dedicated deployment with a separate database for physical isolation. Reusing a diary's database across installations is unnecessary.

**Configuration.** Both settings are off by default. `COMMUNITY_HUB=true` enables the hub routes, including a local path to the scoring functions. A diary using a different server sets only `COMMUNITY_URL` to its HTTPS origin. The API makes outbound requests with redirects disabled. There is no automatic discovery or registration of installations. A new origin requires a separate link. Configure rate limits for device requests and token polling at the public reverse proxy, especially when the API sees a private proxy address.

**Identity.** A local account authenticates only to its own deployment. A hub account explicitly creates a profile with an independent UUID and alias. The user's attached diaries can read standings, join challenges and submit or withdraw contributions on that profile. They cannot administer its devices or access the hub diary. Pair only with trusted installations. The device-code flow is specific to this API. Use the OpenAPI schemas from a hub deployment for the exact request bodies.

| Under `/api/v1/community-hub` | Authorization and effect |
| --- | --- |
| `GET /account`, `POST /profile`, `DELETE /devices/{id}` | Hub login. Manage profile and individual grants. |
| `POST /device`, `POST /approve`, `POST /token` | Request a code with a label. Approve the displayed code under the hub login within 10 minutes. Exchange the private device code once. A pending approval returns 409, an expired request returns 410. |
| `POST /challenges` | Hub login. Create a distance challenge in an open club. |
| `GET /dashboard`, `POST /challenges/{id}/join` | Hub login or device bearer. The dashboard contains the challenge catalog. Only participants see standings. Only the profile owner sees their contribution details. |
| `POST /challenges/{id}/contributions`, `DELETE /challenges/{id}/contributions/{fingerprint}` | Same authorization. Apply one declared result or erase its measurements and prevent replay. |
| `DELETE /device` | Device bearer. Revoke this grant only. |

The hub stores token hashes. The diary encrypts the device secret using a key derived from its own signing secret, with owner and server as authenticated data. A signing secret change may require reconnecting. Pairing never sends a diary login to the hub. Product analytics, subscription and AI limits are independent.

**Consent and delivery.** The diary UI talks to `/api/v1/community`. Joining publishes no workouts. Candidate selection checks the entire merged group for blocked or private sources, including Strava API records. The local preview can show time. The distance challenge fact has only `fingerprint`, `day` in the challenge time zone, `sport` and positive integer `distance_m`. No route, wellness data, notes or original file is included. A peer can still infer information from contributions. These data are pseudonymous.

The v1 fingerprint is the lowercase SHA-256 hex digest of UTF-8 `eh-v1/{profile UUID}/{sport}/{start}`. Use a lowercase canonical profile UUID, one of `running`, `cycling`, `swimming`, and UTC start in Python ISO format with the +00:00 offset and six digits for non-zero microseconds. This duplicate key does not establish authenticity. Matching starts with conflicting distances or days return 409. Different device clocks can cause a missed duplicate. Results are self-reported and unsuitable for prizes or verified segment records.

For remote delivery, commit the approved projection digest and local reference before sending. Recheck the owner, current eligibility and exact projection before each attempt. A background worker periodically rechecks previously shared entries locally. A blocked, missing or changed record causes a withdrawal. During outages the queue is stored in PostgreSQL. A withdrawal clears the day and distance and retains a tombstone per profile, challenge and fingerprint. Late retries return 410. The hub computes totals, rankings and the earned badge from currently valid rows. Losing access to an installation never removes the profile. If a grant is revoked before a pending withdrawal reaches the hub, finish the withdrawal on the hub or reconnect that profile. Daily local clubs and their existing leaderboards remain separate.

A device grant expires after 24 hours unless the token is successfully used. This bounds unused grants after a lost exchange response. Code issuance, approval and exchange have separate limits. Clients behind an ordinary reverse proxy share the proxy address budget. During an outage the local `GET /api/v1/community/published` lists this diary’s deliveries for offline withdrawal. Only the hub can confirm current standings.

Keep all migrations through the active revision on rollback. With schema `0049`, never run a hub that lacks membership checks. Disable the hub and drain earlier processes before switching to an incompatible image. Downgrade refuses to drop access controls while restricted clubs exist.

### Clubs and records

The Community menu groups cross-server activities and local-only features separately. Training groups of 2–6, journal clubs, the feed and local achievements stay on the diary server. They have independent identifiers, codes and audiences. Local features work without a community profile.

Migration `0049` keeps existing clubs open. Choose access once at creation. Open clubs accept direct joins and their challenges are open to everyone. Approval clubs appear in the directory. Only the organizer sees applicants and can approve a specific request. Invitation-only clubs are absent from the directory for nonmembers. The organizer issues one single-use code valid for seven days. The hub stores a digest. Send the code in the POST body only. Preview discloses just the club name and ID. Acceptance validates and consumes it under the club lock. Replacing or revoking a code invalidates the previous one.

Restricted challenges, contributions, sessions and club standings require membership. Leaving or removal clears attendance and club sharing, deactivates entries and withdraws results in that restricted club. Tombstones prevent stale retries. Leaving an open club preserves independent challenge entries. Only the organizer can remove someone from a restricted club.

Migration `0046` adds independent club memberships and group sessions. A club owner automatically joins, schedules sessions, controls capacity, cancels future sessions and confirms attendance after the start. Joining a challenge never silently joins a club. The roster is visible to its organizer. Any member of the open club can see meeting locations including prior sessions. A club row lock protects registration and capacity. Leaving drops registrations, attendance and club visibility. Owners cannot leave.

Club and global statistics require separate opt-ins, both off by default. Club tables cover members' contributions in that club and are visible to members. Global standings cover only open club challenges and are visible to community users. For each audience count one fingerprint per athlete and sport and omit conflicting distances. Personal badges cover cumulative 5 km running, 100 km cycling, 1 km swimming, and confirmed group attendance. Withdrawing a fact affects the selected challenge. Separate contributions to other challenges remain. As a coarse abuse check, daily totals of distinct declarations per athlete and sport cannot exceed 24 hours at 12.5, 35 or 5 m/s for running, cycling or swimming. Declared distance cannot award official records.

Migration `0047` adds official courses, attempts, pairing limits and separate delivery kinds. Migration `0048` adds the activation deadline for new device grants. A failed visibility opt-out is queued just like a withdrawal. Existing results can remain visible until the hub confirms. Reconnect the same profile or use the hub directly if a grant becomes invalid. Session analytics and billing are outside this protocol.

| Path under `/api/v1/community-hub` | Operation with profile or linked device |
| --- | --- |
| `GET /groups`, `POST /groups` | Directory, memberships, sessions, stats and badges. Create with `name` and optional `access` (`open` by default, `approval` or `invite`). |
| `POST /groups/{club}/join`, `/leave` | Join an open club or leave a club. |
| `POST /groups/{club}/request`, `/cancel` | Apply or cancel a pending application. |
| `POST /groups/{club}/requests/{id}/approve`, `/reject`, `/groups/{club}/members/{profile}/remove` | Organizer decisions. |
| `POST /groups/{club}/invite`, `/revoke` | Issue or replace, or revoke a single-use code. |
| `POST /groups/invitations/preview`, `/groups/{club}/accept` | Preview, then join using `code`. |
| `POST /groups/global`, `/groups/{club}/stats` | Set the independent boolean `enabled` for that audience. |
| `POST /groups/{club}/challenges`, `/groups/{club}/events` | Organizer creates a challenge or a meeting with sport, zoned start, location and capacity. |
| `POST /events/{event}/join`, `/leave`, `/cancel`, `/attendance` | Reserve or release a spot. Only organizers can cancel a session or mark attendance. |
| `GET /segments`, `GET /segments/{id}` | Official running and cycling courses. The catalog includes official times and personal attempts. |
| `POST /segments/{id}/attempts`, `DELETE /segments/{id}/attempts/{fingerprint}` | Submit one GPS excerpt for review or erase a result and prevent late replay. |

The diary exposes these actions through `/api/v1/community`. Use local `GET /segments/{id}/candidates` for a preview of up to 50 recent eligible GPS activities of that sport, up to 100,000 samples each. Consent binds the selected local activity and exact matched interval by digest. Private sources and privacy disks plus a conservative 60 m margin exclude an effort. Only the matched interval is transmitted. Hub attempts contain `consent=true`, `category` (open, men or women), `day` (UTC), `evidence` (3–160 characters for the reviewer), `track` (latitude, longitude, integer milliseconds since the first fix, up to 24,000 samples) and `fingerprint`. Hash `eh-segment-v1/{profile UUID}/{segment UUID}/{activity start}` using the distance protocol's timestamp and digest encoding. The location and day remain sensitive. Do not include credentials in evidence.

A directed course has 2–500 vertices, legs of 0.5–2,000 m, endpoints at least 40 m apart and length 200 m to 50 km. Both sides check direction, ordered corridor coverage (15 m), gate timing, elapsed time including stops, gaps (10 s or 60 m), speed spikes and sustained speed. The diary selects the fastest complete pass. The hub independently replays the submitted interval and rejects repeated active traces. A trace cannot establish who recorded it.

Only a logged-in hub reviewer listed in `COMMUNITY_REVIEWERS` can use local `POST /segments`, `GET /segments/review?offset=0` and `POST /segments/review/{id}`. Reviewers must independently confirm origin, athlete, time and category against a timing sheet or other independent evidence. They cannot decide their own attempts. The decision includes a reason and the expected status to prevent stale rejection of an approved record. Only approved best times count. Ties share a place. Open, personal, KOM and QOM standings update on withdrawal or reversal. A decision erases GPS and evidence. Access to unresolved attempts expires after 30 days and the background worker clears their payloads. Operators should also limit backup retention.

[Dedicated host setup](README.md#running-a-dedicated-community-hub) uses an isolated Compose project. The edge limits community requests to 8 MiB and overwrites the peer header. Enable `COMMUNITY_EDGE` only behind this edge with no exposed API port. The pairing budget is 60 requests per minute per peer across issuance, approval and exchange. The database retains short-lived keyed counters. Ordinary private proxies require their own limits. Run `./scripts/check-community.sh` to validate Compose and Caddy without deploying.

### Local achievement progression

Personal achievements stay on the diary server and reuse the existing `/stats`
album (`MedalCollection`) plus a compact Today card. `services/achievements_engine.py`
is the single catalog for 30 priority rules (regular, one-time, seasonal),
points and 10 levels; old album visuals and old server keys map through
`visual_id`/legacy keys and are not awarded twice. Occurrence ids make awards
idempotent (lifetime keys are timezone independent, recurring rules use the
closed local week, seasonal rules use the actual completed challenge entry id
and calendar quarter). Migration `0055` adds stable award columns, settings,
explicit rest-day confirmations and grouped in-app notification moments while
preserving every legacy row; `POST /achievements/backfill` supports a silent
dry-run/apply reconciliation and never deletes historical medals. Ingestion
evaluates a bounded window transactionally after canonical save, historic rows
stay silent, private/Strava personal awards are not shareable without current
public eligibility, and Telegram is preview-only opt-in with no external send.
No global score leaderboard, AI call or EE dependency is added.

## Coach evidence

The API validates and caches versioned bilingual JSON in `knowledge/cards/`.
The Docker builder includes these files in the maturin wheel. The runtime
reads installed data when the source directory is absent. Rebuild and restart
after review. The public methodology catalog keeps URL strings in `sources`
and adds structured PMID, DOI and publication year in `references`.

The built-in coach and MCP share `search_knowledge`. The existing
`get_methodology_guide` tool still requires `read:plan` and live coaching ACLs.
Optional `topic`, `discipline` and `level` filters narrow
`methodology.science_cards` to at most three matches. A plan caps the level.
Without a plan or explicit level, retrieval defaults to beginner. An explicit
discipline takes priority. Otherwise the multisport topic or triathlon keywords
in the question take precedence over upcoming workouts. The owner prompt can also use recent
activities and ranks by words in the latest question and plan axes.
Evidence confidence is editorial. An emerging coaching practice cannot be
classified as a meta-analysis or recommended to beginners.

Run `python3 scripts/fetch_evidence.py --months 3` (or `--months 12` for initial
backfill) to collect review candidates with PMID/DOI deduplication across
`knowledge/cards/` and `knowledge/inbox/state/seen.json`.
[Manual review](knowledge/inbox/README.md) separates drafts from runtime data.
A ready monthly read-only GitHub Actions workflow lives in
`knowledge/inbox/evidence-digest.yml` (1st of each month, 3-month window,
artifact-only output); the runtime never calls research APIs or auto-publishes cards.
