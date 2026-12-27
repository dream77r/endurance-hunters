"""Check the index or all snapshots reachable from a public commit, without printing matches."""

import hashlib
import re
import subprocess
import sys
from pathlib import PurePosixPath

REVIEWED = {
    "apps/web/public/preview-ru.png": (
        "8443a0af8e6223b9dd07d0d5c75c7c43509a6e2bfffc7b739c4a7ea46ed51244"
    ),
    "apps/web/public/preview-en.png": (
        "63296112be376bb6e50e85eb1d763163e32f25241d858798cb7faa5eb8be83ae"
    ),
    "apps/api/tests/fixtures/run_relative.fit": (
        "ae893718b2d2ece417e74b272b78ed648e5346ce8de1722b04ac06110aeddcdd"
    ),
    "apps/api/tests/fixtures/run_utc.fit": (
        "b81bb1162cf6114f5961a3db5d8e02b4928f711152d4f06c9f2c691fdd9931b8"
    ),
    "apps/api/tests/fixtures/triathlon_utc.fit": (
        "e9d33007d5cc572bcc50c215cc0fcef0cbbc3b11b35bff7a09489eedc0b284fc"
    ),
    "apps/web/public/fonts/jetbrains-mono/cyrillic.woff2": (
        "4995a9a43ac659ec32fcd8b463755cd6a07b31a6e6b3894a6a153b661cf490e2"
    ),
    "apps/web/public/fonts/jetbrains-mono/latin.woff2": (
        "2c32b9b3ee358c119e210f6f5195f9bd34894d78a785ff2e95d60e718e400af4"
    ),
}
BLOCKED = {
    ".ssh",
    ".aws",
    ".bb",
    ".idea",
    ".vscode",
    "ee",
    "data",
    "project.md",
    "node_modules",
    ".venv",
    "target",
    "dist",
    ".npmrc",
    ".netrc",
    ".pypirc",
    "id_rsa",
    "id_ed25519",
    ".env",
    "credentials.json",
}
SUFFIXES = (
    ".fit",
    ".gpx",
    ".tcx",
    ".har",
    ".pem",
    ".key",
    ".p12",
    ".pfx",
    ".log",
    ".dump",
    ".sql",
    ".sqlite",
    ".sqlite3",
    ".db",
    ".bak",
    ".csv",
    ".jsonl",
    ".zip",
    ".gz",
    ".whl",
    ".kdbx",
)
EMAIL = re.compile(r"[\w.+-]{1,64}@([\w.-]+\.[a-z]{2,})", re.I)
EXAMPLE = {
    "example.com",
    "example.org",
    "example.test",
    "demo.endurancehunters.org",
    "users.noreply.github.com",
    "noreply.github.com",
}


def private_path(path):
    p = PurePosixPath(path.lower())
    return (
        private_text(path)
        or bool(BLOCKED.intersection(p.parts))
        or any(x.startswith(".env.") and x != ".env.example" for x in p.parts)
        or str(p).startswith(("docs/plans/", "docs/research/", "docs/superpowers/"))
        or p.name.endswith(SUFFIXES)
    )


GITHUB_BOT = "noreply@github.com"


def public_email(email):
    return email == GITHUB_BOT or email.endswith(
        ("@users.noreply.github.com", "@noreply.github.com")
    )


def private_text(text):
    contacts = {
        GITHUB_BOT,
        "hello@endurance-hunters.org",
        "privacy@endurance-hunters.org",
        "security@endurance-hunters.org",
    }
    return any(
        m.group(1).lower() not in EXAMPLE and m.group().lower() not in contacts
        for m in EMAIL.finditer(text)
    ) or bool(re.search(r"/(?:home|Users)/[^/\s]+/|\bthr_[a-z0-9]{9,}\b", text))


def git(*args):
    return subprocess.check_output(["git", *args])


def check(revision):
    if revision and git("rev-parse", "--is-shallow-repository").strip() != b"false":
        sys.exit("Full checkout required")
    if revision and len(git("rev-list", "--max-parents=0", revision).splitlines()) != 1:
        sys.exit("Unexpected history roots")
    commits = git("rev-list", revision).decode().splitlines() if revision else [None]
    if revision:
        subprocess.run(
            ["gitleaks", "stdin", "--redact", "--no-banner"],
            input=git("log", "--format=%B", revision),
            check=True,
        )
    seen = set()
    failures = 0
    for commit in commits:
        if commit:
            metadata = git("show", "-s", "--format=%an <%ae>%n%cn <%ce>%n%B", commit)
            emails = git("show", "-s", "--format=%ae%n%ce", commit).decode().splitlines()
            if private_text(metadata.decode(errors="replace")) or not all(
                public_email(email) for email in emails
            ):
                print("Review commit metadata", commit[:12])
                failures += 1
            entries = git("ls-tree", "-rz", commit)
        else:
            entries = git("ls-files", "--stage", "-z")
        for entry in entries.split(b"\0"):
            if not entry or entry in seen:
                continue
            seen.add(entry)
            info, name = entry.split(b"\t", 1)
            mode, kind, last = info.decode().split()
            path = name.decode()
            unsafe = mode not in {"100644", "100755"}
            if not unsafe:
                data = git("cat-file", "blob", last if commit else kind)
                if path in REVIEWED:
                    unsafe = hashlib.sha256(data).hexdigest() != REVIEWED[path]
                else:
                    unsafe = private_path(path) or b"\0" in data or private_text(data.decode())
            if unsafe:
                print("Review file", "<private path>" if private_text(path) else repr(path))
                failures += 1
    if failures:
        sys.exit("Public tree check failed")


if __name__ == "__main__":
    if len(sys.argv) > 2 and private_text(sys.argv[2]):
        sys.exit("Review outgoing ref name")
    check(None if sys.argv[1] == "--staged" else sys.argv[1])
