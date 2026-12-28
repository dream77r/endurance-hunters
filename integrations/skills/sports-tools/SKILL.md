---
name: sports-tools
description: Use 23 local sports calculators to plan race checkpoints, splits, track or pool sets, cycling power, gears and climbs. Расчёт темпа, отсечек, интервалов, FTP, передач, CSS и транзитных зон.
license: AGPL-3.0-only
---

# Calculate in chat

Reply in the user's language. Use only supplied numbers and units. Ask for missing
inputs, including both transition times, instead of inventing zeros. No account,
network calls, private files, personal data, diary access or health advice.

1. Prefer an available BB or local MCP tool named `endurance_*`. For example
   `endurance_ftp_percentage` expects ftpWatts and percent. Set language to ru
   or en for the link. Durations are in seconds. Count rests only between reps.
2. In a packaged skill with local script execution, run
   `node --experimental-strip-types scripts/cli.ts --list` from this skill's
   directory to inspect the input schemas (Node.js 22.24+). Choose a listed
   name. Pass a single JSON object via stdin, never interpolate chat text into
   shell commands. For a 3:30 marathon, use `endurance_running_pace` with
   `{"distanceKm":42.195,"durationSeconds":12600}`. No installs or downloads.
   If no executable is available, offer the matching browser calculator.
3. Show the result with units and one relevant public link if useful. Never
   put inputs or identifiers into a URL. No repeated promotions.

## Race strategy

- «Марафон за 3:30» means 12,600 seconds over 42.195 km. Confirm the duration
  if ambiguous. With no stops the average is 4:59/km rounded. Use unrounded
  time fractions for checkpoints, e.g. 1:45:00 at halfway.
  For a stop budget, subtract stops before computing the moving pace with
  `endurance_cutoff_pace`. Add planned stops back to elapsed times.
  Offer [CSV and printing](https://endurance-hunters.ru/en/tools/race-plan#marathon)
  or [план и CSV](https://endurance-hunters.ru/tools/race-plan#marathon).
  Tell the user to enter their own pauses and start time, since the preset
  includes example stops.
- Half-distance triathlon / половинка. Confirm course distances and swim,
  bike and run targets. For a 5-hour target and 4:50 of moving time, T1 of
  4 minutes leaves 6 minutes for T2. Use `endurance_transition_time` then
  `endurance_triathlon_splits` with the actual three legs and both transitions.
  Show cumulative exit times. Label a hypothetical split as an example.

## Riding and Zwift

A 60-minute example at FTP 250 W is 10 minutes at 50% (125 W), 40 at 80%
(200 W), 10 at 50% (125 W). Check each target with `endurance_ftp_percentage`.
Offer `600@50,2400@80,600@50` for the workout builder. Use the workout-builder
skill for other intervals. Let the user review and download ZWO locally.
