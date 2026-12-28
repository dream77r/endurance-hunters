"""Build deterministic plugin ZIPs from an explicit list of public files."""

import argparse
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parent
LAB = ROOT.parent / "apps/web/src/tools/lab"
SCRIPTS = {
    "engine.ts": LAB / "engine.ts",
    "catalog.ts": LAB / "catalog.ts",
    "registry.ts": ROOT / "bb/registry.ts",
    "schema.ts": ROOT / "bb/schema.ts",
    "cli.ts": ROOT / "bb/cli.ts",
}
CALCULATORS = (
    "running-pace",
    "triathlon-splits",
    "watts-per-kg",
    "swimming-css",
    "workout-builder",
    "workout-export",
    "training-data-import",
)
ALL_SKILLS = (*CALCULATORS, "training-week", "plan-vs-actual", "race-preparation")


def build(target: str, output: Path) -> None:
    source = ROOT / target
    skills = CALCULATORS if target == "calculators" else ALL_SKILLS
    files = {f"skills/{name}/SKILL.md": ROOT / "skills" / name / "SKILL.md" for name in skills}
    if target != "claude":
        files["skills/sports-tools/SKILL.md"] = ROOT / "skills/sports-tools/SKILL.md"
        files.update({f"skills/sports-tools/scripts/{name}": file for name, file in SCRIPTS.items()})
    files["LICENSE"] = ROOT.parent / "LICENSE"
    if target != "calculators":
        files[".mcp.json"] = source / ".mcp.json"
    if target == "claude":
        files[".claude-plugin/plugin.json"] = source / ".claude-plugin/plugin.json"
        files[".claude-plugin/icon.png"] = source / ".claude-plugin/icon.png"
        files["README.md"] = source / "README.md"
    else:
        files[".codex-plugin/plugin.json"] = source / ".codex-plugin/plugin.json"
        files["assets/icon.svg"] = ROOT.parent / "apps/web/public/icon.svg"

    path = output / f"endurance-hunters-{target}.zip"
    with ZipFile(path, "x") as archive:
        for name, file in files.items():
            if file.resolve() != file or not file.is_file():
                raise ValueError(f"Expected a regular file without symlinks: {file}")
            archive.writestr(ZipInfo(name), file.read_bytes(), compress_type=ZIP_DEFLATED)
    print(path)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="Output directory for new ZIP files")
    directory = parser.parse_args().output
    directory.mkdir(parents=True, exist_ok=True)
    for target in ("openai", "calculators", "claude"):
        build(target, directory)
