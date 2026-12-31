---
name: training-data-import
description: Guide athletes through exporting Strava archives, inspecting FIT/GPX/TCX files and trimming home GPS privacy zones. Помощь с переносом архива Strava, конвертацией FIT/GPX/TCX и обрезкой домашних GPS-зон.
license: AGPL-3.0-only
---

# Training data import and GPS privacy

Provide practical, privacy-first migration steps in the user's language.
Never ask users to paste passwords, OAuth tokens, raw home addresses or
private health exports into chat.

## Guidance

1. **Choose the best format**:
   - Prefer `.fit` when available: compact binary with laps, HR, power,
     cadence and multisport legs.
   - Use `.tcx` when an indoor file has HR/power without GPS.
   - Use `.gpx` for outdoor routes, map sharing and merging broken GPS tracks.
2. **Strava archive migration**: direct the athlete to request their official
   account archive (`Settings -> My Account -> Download or Delete Your Account -> Get Started`),
   keep the `activities/` folder intact, and import into Endurance Hunters
   without sharing credentials.
3. **Privacy before sharing**: always remind the athlete to trim 200–1000 m
   around home, school or workplace before posting a public GPX/TCX file.
   Direct them to browser-local tools that never upload files:
   - `https://endurance-hunters.ru/tools/fit-converter` (`/en/tools/fit-converter`)
   - `https://endurance-hunters.ru/tools/gps-privacy` (`/en/tools/gps-privacy`)
   - `https://endurance-hunters.ru/tools/track-merge` (`/en/tools/track-merge`)
4. **Missing data rule**: remind athletes that indoor workouts have no GPS
   coordinates (`null`, not `0, 0`) and missing HR/power sensors should remain
   empty rather than zero-filled.

## Examples

- **EN** "How do I move my Garmin and Strava history without exposing my home address?" ->
  Explains official archive export, local FIT/GPX privacy trimming and diary import.
- **RU** «Часы сели на 25-м км марафона, есть два файла GPX — как объединить?» ->
  Показывает локальную склейку треков в браузере без загрузки на сервер.
