# Synthetic Endurance Dataset v1

Open-source synthetic training dataset for testing endurance analytics, file parsers and AI training coaches without using real athlete data. License: **AGPL-3.0-only**.

## Contents

- `athletes.json` — three synthetic athletes (`runner-10k`, `cyclist-granfondo`, `triathlete-olympic`) with planned weeks, completed sessions, calendar constraints, intentional `null` sensor gaps (missing HRV, missing sleep, indoor sessions without GPS) and verified reference summaries.
- `generate.py` — deterministic Python generator that builds valid `.gpx`, `.tcx` and `.zwo` files on demand:

```bash
python3 datasets/synthetic-endurance-v1/generate.py /tmp/eh-synthetic
python3 -m unittest datasets/synthetic-endurance-v1/test_dataset.py
```
