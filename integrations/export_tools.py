"""Export a standalone BB plugin, Codex marketplace and skills from reviewed files."""
import argparse
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

from build import ALL_SKILLS, ROOT, SCRIPTS, build


def export(out: Path) -> None:
    out.mkdir(mode=0o700, parents=True, exist_ok=False)

    def copy(source: Path, target: str) -> None:
        if source.resolve() != source or not source.is_file():
            raise ValueError(f"Expected regular source file: {source}")
        dest = out / target
        dest.parent.mkdir(parents=True, exist_ok=True)
        dest.write_bytes(source.read_bytes())

    for name in ("package.json", "package-lock.json", "tsconfig.json", "server.ts", "server.test.ts",
                 "cases.ts", "mcp.ts", "local.test.ts", ".gitignore"):
        copy(ROOT / "bb" / name, name)
    copy(ROOT.parent / "LICENSE", "LICENSE")
    copy(ROOT / "TOOLS.md", "README.md")
    if (ROOT / "PLUGIN_OVERVIEW.md").exists():
        copy(ROOT / "PLUGIN_OVERVIEW.md", "PLUGIN_OVERVIEW.md")
    for name, source in SCRIPTS.items():
        copy(source, name)
        copy(source, "skills/sports-tools/scripts/" + name)
    for skill in (*ALL_SKILLS, "sports-tools"):
        name = f"skills/{skill}/SKILL.md"
        copy(ROOT / name, name)
    catalog = []
    with TemporaryDirectory() as tmp:
        for target in ("calculators", "openai"):
            build(target, Path(tmp))
            with ZipFile(Path(tmp) / f"endurance-hunters-{target}.zip") as package:
                name = json.loads(package.read(".codex-plugin/plugin.json"))["name"]
                expected = "endurance-hunters" + ("-calculators" if target == "calculators" else "")
                if name != expected:
                    raise ValueError("Unexpected package name")
                package.extractall(out / "plugins" / name)
            catalog.append({
                "name": name,
                "source": {"source": "local", "path": f"./plugins/{name}"},
                "category": "Data & Analytics",
                "policy": {"installation": "AVAILABLE", "authentication": "ON_INSTALL"},
            })
    index = out / ".agents/plugins/marketplace.json"
    index.parent.mkdir(parents=True)
    index.write_text(json.dumps({
        "name": "endurance-tools",
        "interface": {"displayName": "Endurance Hunters"},
        "plugins": catalog,
    }, indent=2) + "\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="A new directory outside the source tree")
    export(parser.parse_args().directory)
