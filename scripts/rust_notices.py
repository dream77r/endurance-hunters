"""Collect license texts for the pinned Rust crates after cargo fetch --locked."""

import json
import subprocess
from pathlib import Path


def notices():
    metadata = subprocess.check_output(
        ["cargo", "metadata", "--locked", "--offline", "--format-version", "1"]
    )
    for package in json.loads(metadata)["packages"]:
        if not package["source"]:
            continue
        folder = Path(package["manifest_path"]).parent
        names = ["LICENSE-MIT", "LICENSE-MIT.md", "LICENSE-BSD-3-CLAUSE", "LICENSE", "LICENSE.txt"]
        files = [next(folder / n for n in names if (folder / n).is_file())]
        if "Unicode-3.0" in package["license"]:
            files.append(folder / "LICENSE-UNICODE")
        yield f"{package['name']} {package['version']} ({package['license']})"
        for file in files:
            yield "\n".join(line.rstrip() for line in file.read_text().strip().splitlines())


if __name__ == "__main__":
    Path("THIRD-PARTY-NOTICES.txt").write_text("\n\n".join(notices()) + "\n")
