# Security Policy

Private vulnerability reports — [security@endurance-hunters.org](mailto:security@endurance-hunters.org).

[Русская версия](docs/ru/SECURITY.md)

## Supported versions

Security fixes are applied to the `main` branch and latest `v0.x` release tags.

## Reporting a vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities (authentication bypass, ACL/coach diary isolation leak, GPS privacy zone bypass, OAuth/MCP token leakage, or credential storage issues).

Instead, report privately via **GitHub Security Advisories** ("Report a vulnerability" in the repository Security tab). Include:
- affected component and endpoint/module;
- minimal reproduction steps;
- potential impact.

We aim to acknowledge reports within 48 hours and provide a fix or mitigation plan promptly.

## Security invariants

- Athlete health diaries (sleep, HRV, RHR, daily stress, check-ins) are strictly private and never exposed on public cards, clubs, or Training Pods.
- Revoking a coach's grant returns `403` immediately on the next request.
- Home/work GPS privacy zones are clipped in `crates/endurance-core` before saving public tracks.
- Personal API tokens and OAuth authorization codes are stored only as SHA-256 hashes.
