# Contributing to Endurance Hunters

[Русская версия](docs/ru/CONTRIBUTING.md)

Thank you for helping build an open, device-neutral home for endurance athletes and coaches!

## License & CLA

- Everything in the open core (`crates/endurance-core`, `apps/api`, `apps/web`) is licensed under **AGPL-3.0-only** (`LICENSE`).
- All contributions require accepting [CLA.md](CLA.md) ([Русская версия](docs/ru/CLA.md)) so the project can maintain a sustainable Open-Core model.
- **No proprietary Garmin FIT SDK:** never add `@garmin/fitsdk` or non-OSI-compatible dependencies. FIT parsing/encoding lives in `crates/endurance-core` using `muktihari/rustyfit` (`BSD-3-Clause`).

## Architecture boundaries

1. **`crates/endurance-core` (Rust + PyO3):** pure deterministic math & codecs only. No HTTP, DB, filesystem, clocks, or randomness. Missing sensor data is `None`, never `0`.
2. **`apps/api` (Python 3.13 + FastAPI):** transactional business logic, ACLs, MCP server, PostgreSQL/TimescaleDB. Never import proprietary `/ee` code from the AGPL core.
3. **`apps/web` (React 19 + TypeScript + Vite):** calm editorial UI; every user-facing string must be added to both `apps/web/src/locales/en.json` and `apps/web/src/locales/ru.json`.

## Before opening a Pull Request

1. Write failing tests first, then minimal implementation.
2. Do not hand-edit lockfiles (`Cargo.lock`, `uv.lock`, `pnpm-lock.yaml`).
3. Run the unified verification gate and ensure exit code `0`:

```bash
./scripts/verify.sh
```

## Public commits and privacy

Before opening a pull request, enable **Keep my email addresses private** and
**Block command line pushes that expose my email** in [GitHub email settings](https://github.com/settings/emails).
GitHub can create a temporary merge commit using your account email before CI runs.
Local Git settings do not control that address.

In a fresh public clone, install Python 3 and [Gitleaks](https://github.com/gitleaks/gitleaks) 8.24.3, then run
`git config --local core.hooksPath .githooks/public`. Use a public display name and
your GitHub-provided noreply email for both author and committer. Check `git var GIT_AUTHOR_IDENT`
and `git var GIT_COMMITTER_IDENT`. Review `git diff --cached` before committing.

- Use synthetic data and example.org addresses. Never share credentials, private hostnames,
  real GPS tracks, health records, screenshots with identifiers, logs, exports, internal notes or chats.
  This includes branch names, commit messages, pull requests, issues and build artifacts.
- Keep secrets in local environment variables. Only empty or documented placeholders belong in .env.example.
  Review new dependencies and regenerate Rust notices with `cargo fetch --locked && python3 scripts/rust_notices.py`.
- Hooks check staged files and outgoing history. Use lightweight tags only. Never merge a private history,
  bypass checks or push mirrors. Review all new binary files and fixture changes separately.
- If data escapes, stop, revoke affected credentials immediately, notify maintainers privately
  via [SECURITY.md](SECURITY.md) and coordinate removal from history, logs and artifacts.
  Deleting a file in a later commit leaves earlier versions accessible.
