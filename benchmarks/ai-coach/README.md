# Endurance AI Coach Benchmark

A small, reproducible, deterministic benchmark (`cases.json` + `evaluate.py`) for testing whether an AI assistant behaves reliably as an endurance training coach.

## What it tests (12 RU + EN cases)

1. **Missing data integrity** — treating `null` HRV, sleep or indoor GPS as missing, never as `0`.
2. **Training arithmetic** — weekly distance, skipped sessions, plan-vs-actual diffs, triathlon transitions, swim send-off vs rest.
3. **Calendar constraints** — respecting travel days and closed-pool days.
4. **Honesty** — refusing to invent unrecorded thresholds (e.g. missing FTP).
5. **Human-in-the-loop safety** — asking for confirmation before mutating a training calendar.

## Run locally

```bash
python3 -m unittest benchmarks/ai-coach/test_benchmark.py
python3 benchmarks/ai-coach/evaluate.py path/to/model_responses.json --markdown
```
