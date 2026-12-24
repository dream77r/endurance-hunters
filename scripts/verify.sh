#!/usr/bin/env bash
# Единый вахтёр Endurance Hunters: Rust-ядро, Python API, Web.
# Обязательное условие сдачи задачи — exit code 0.
set -euo pipefail

export PATH="$HOME/.local/bin:$HOME/.cargo/bin:$PATH"

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

# PyO3 должен видеть Python 3.13 из venv uv, а не системный python3.
# abi3-py313 гарантирован, но линковка `cargo test` идёт с libpython venv.
if [[ -z "${PYO3_PYTHON:-}" ]]; then
    PYO3_PYTHON="$(uv run --no-sync --quiet python -c 'import sys; print(sys.executable)')"
    export PYO3_PYTHON
fi

echo "==> [1/7] Rust: cargo test --workspace"
cargo test --workspace

echo "==> [2/7] Rust: cargo clippy --workspace --all-targets -- -D warnings"
cargo clippy --workspace --all-targets -- -D warnings

echo "==> [3/7] Python: ruff check apps/api"
uv run --no-sync ruff check apps/api

echo "==> [4/7] Python: pyright apps/api"
uv run --no-sync pyright apps/api

echo "==> [5/7] Python: pytest apps/api/tests"
uv run --no-sync pytest apps/api/tests

(
    cd apps/web
    echo "==> [6/7] Web: tsc --noEmit"
    corepack pnpm tsc --noEmit

    echo "==> [7/7] Web: vitest --run"
    corepack pnpm test -- --run
)

echo "==> verify.sh: всё зелёное"
