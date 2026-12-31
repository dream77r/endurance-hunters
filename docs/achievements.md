# Achievement progression v1

This release makes personal progression visible in Endurance Hunters without
pressuring volume, adding AI calls, paid-tier advantages or outbound messages.
The score reflects experience and regularity, not fitness.

## Existing album and canonical mapping

`/stats` already has the personal `MedalCollection`/`year.ts` album with 56
visual goals and `/clubs` has personal achievement interactions. Those visuals
remain. The 57th album card is the new `swim2000` step; existing swim 1500 and
1900 m thresholds and cycling `160934.4 m` (100 miles) are unchanged.

`services/achievements_engine.py` is the single catalog for keys, points,
levels, titles/how-to text and occurrence ids:

- 30 priority rules: 8 regular, 20 one-time and 2 seasonal.
- 11 existing album goals map to priority one-time rules through `visual_id`:
  `run5000`, `run10000`, `run21097.5`, `run42195` (`marathon_finisher`),
  `bike25000`, `bike50000`, `bike100000` (`first_century_ride`),
  `bike160934.4`, `swim500`, `swim1000`, `days100`.
- The old special `comeback` visual maps to the regular `comeback_14d` rule.
- The remaining 44 old visuals are preserved with 0 progress points: lifetime
  totals, session counters, weeks4, extra distance steps and special patterns.
  They are not duplicated into new point rules.
- Existing server `green_week_90pct` remains a closed-week regular recognition
  (2 points inside the weekly cap). Legacy `challenge_finisher` stays a 0-point
  legacy badge; new finishes use `challenge_finish` per actual entry id.
- 9 new one-time priority entries were added: `days1`, `days5`, `days10`,
  `days25`, `days50`, `days250`, `days500`, `swim2000`, `multisport_first`.
  8 new regular rules and 2 seasonal rules were added; their points are listed
  below.

## Rules and points

Levels use provisional thresholds `0, 10, 25, 45, 70, 100, 145, 200, 280, 400`
(10 levels).

Regular rules are capped at **3 recurring points per local week**; earned
entries beyond the cap stay as 0-point collection recognitions/renewals:

| Key | Points | Rule |
| --- | --- | --- |
| `week_active_2_days` | 1 | Two distinct local training days in a week. |
| `week_goal_met` | 2 | Closed week with distinct days ≥ goal: planned days when a plan exists, else selected 2–5 (default 2). |
| `week_first_planned_done` | 0 | First confirmed plan-following workout of the week (collection recognition only). |
| `week_checkin_3_days` | 1 | Three distinct explicit check-in dates in a closed week; no health score or inference. |
| `week_rest_confirmed` | 1 | Athlete-confirmed planned rest day in a week with a plan; not requested without a plan. |
| `week_variety_2_sports` | 1 | Two distinct sports on planned days of a closed week when voluntarily added. |
| `four_week_streak` | 3 (capped) | Four consecutive closed successful personal weeks; history persists after a pause. |
| `comeback_14d` | 3 (capped) | First training after a ≥14-day gap, once per quarter; absence itself is never rewarded. |
| `green_week_90pct` (existing) | 2 | Existing 90% adherence, ≤12% overrun and no 5/5 fatigue rule, only finalized for a closed week. |

One-time milestones (20 rules): distinct day totals `1/5/10/25/50/100/250/500`
give `1/2/3/3/5/5/8/8`; single activities running 5/10/21.0975/42.195 km give
1/2/3/5; cycling 25/50/100/160.9344 km give 1/2/3/5; swimming 0.5/1/2 km give
1/2/3; first recorded multisport gives 3 (not a race claim). Only top-level,
non-merged, non-excluded activities not in the future count. Lifetime occurrence
ids use `<key>:lifetime`, independent of timezone.

Seasonal (2 rules): `challenge_finish` gives 2 points per actual completed
`ChallengeEntry` id using its historical finish/end date; a named calendar
quarter with 3 distinct completed entries earns `season_challenge_collection`
(5 points, once per quarter, never invented while inactive).

### Simulation rationale

Four closed synthetic weeks with activities on distinct days and weekly goal
matching cadence:

| Cadence | Routine points | Day milestones | Total | Level |
| --- | --- | --- | --- | --- |
| 2 sessions/week (8 days) | 3 × 4 = 12 | `days1`+`days5` = 3 | 15 | 2 |
| 3 sessions/week (12 days) | 3 × 4 = 12 | `days1`+`days5`+`days10` = 6 | 18 | 2 |
| 5 sessions/week (20 days) | 3 × 4 = 12 | same = 6 | 18 | 2 |

Routine points are volume-neutral: more sessions or distance never increase
the weekly cap. Ordinary awards are 1–2 points, meaningful milestones 3–5 and
rare/long ones 8.

## Storage, migration and reconciliation

Migration `0055_achievement_progression.py` adds `occurrence_id`, `points`,
`kind`, `source`, `updated_at` to `user_achievements` with a partial unique
index on `(owner_id, occurrence_id)`, widens category/key checks, and adds
`achievement_settings`, `achievement_rest_days` and
`achievement_notifications` (unique grouped moment). Legacy rows keep their
dates/details; downgrade removes only new columns/tables and never deletes old
medals.

Occurrence ids: lifetime `<key>:lifetime`; regular
`<key>:week:<local Monday>`; comeback `comeback_14d:quarter:<year>-Q<n>` with
its return week in details; seasonal `challenge_finish:entry:<entry_id>` and
`season_challenge_collection:quarter:<year>-Q<n>`.

`POST /achievements/backfill?dry_run=true|false` reconciles only true legacy
rows inside a savepoint and silently backfills history. Dry-run rolls back;
apply creates no notifications. Canonical live/backfill points are never
overwritten (for example a capped green-week award keeps 0/1 points), legacy
green-week points are allocated within the same 3-point weekly cap, and a
legacy `challenge_finisher` mapped to one entry stays mapped with its actual
historical finish day when another challenge completes later. Duplicates are
kept as `legacy-duplicate:<id>` with 0 points; one ambiguous legacy badge with
several entries is preserved unassigned rather than falsely mapped to multiple
ids. Repeating apply is idempotent. Lifetime one-time checks skip already
earned occurrences and use `LIMIT 1` first crossings; seasonal checks only
query missing finish occurrences, so repeated imports do not scan the whole
history.

Evaluation runs transactionally under an owner advisory lock after successful
canonical ingestion (bounded to current plus two previous local weeks; archive
imports once per batch; one-time/seasonal queries are bounded SQL) or via
`POST /achievements/evaluate`. In-app notification moments are created only for
genuine recent live awards; historic imports/backfill stay silent. Telegram is
opt-in metadata plus preview/test endpoints returning `sent=false` with no
network call; there is no email.

## API, UI and privacy

New endpoints: `GET /achievements/progress` (and `/achievements/collection`,
plus the same payload in `GET /achievements`), `PUT /achievements/settings`,
`POST /achievements/rest-day`, `POST /achievements/backfill`,
`GET /achievements/notifications`,
`POST /achievements/notifications/{id}/read`,
`GET /achievements/telegram-preview`, `POST /achievements/telegram-test`.
Existing challenge pages and reward tiers are unchanged; no global score
leaderboard or friend comparison is added.

No second screen: `TodayWindowPage` adds a compact level/progress/newest/closest
card with unread live moment dismissal and a link to `/stats`. The existing
`MedalCollection` on `/stats` keeps one album: compact level/week/newest/closest
and settings summary at the top, the original 57 visual cards with year filter,
rarity, history and posters, plus only the new unrepresented categories
(regular/seasonal/new one-time/legacy) inside the same album. The summary panel
does not repeat the catalog. All strings are in `ru.json` and `en.json`.

Personal private/Strava activities still earn personal awards, but `can_share`
now requires the exact original evidence/date to remain currently eligible:
distance and multisport posters verify the original activity id, day milestones
verify the exact crossing day and public day count up to it, and seasonal
posters require every actual challenge entry/date to be public (not merely any
intersection with public ids). Weekly awards also verify their exact event day:
`week_active_2_days` requires two public days up to the awarded date,
`week_variety_2_sports` requires two public sports on planned days up to the
awarded date, `week_first_planned_done` and comeback require the exact original
activity id on that day. Closed-week goals show shareable evidence only without
plan-derived goals and with no private days in the week; streaks require four
public non-plan weeks, and green-week never shares private plan/fatigue details.
Withdrawal, merge or a later private source immediately forbids sharing while
keeping the personal date and points; check-ins and rest confirmations are
never shareable. UI `AwardShare` uses the server's exact `can_share` for dated
posters and local-only save otherwise; shared poster captions use actual
credited points (including weekly cap 0/1 and accumulated occurrences) or a
neutral personal-award caption instead of the nominal rule value.
Progress responses contain counts and catalog metadata, not raw health details.
