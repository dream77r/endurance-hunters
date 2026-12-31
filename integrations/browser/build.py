"""Create an unpackable MV3 distribution with the manifest at the ZIP root."""

import argparse
import json
from itertools import pairwise
from pathlib import Path
from struct import pack
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo
from zlib import compress, crc32

ROOT = Path(__file__).resolve().parent
SOURCES = (
    "popup.html",
    "popup.css",
    "popup.mjs",
    "calculators.mjs",
    "track.mjs",
    "_locales/en/messages.json",
    "_locales/ru/messages.json",
)


def icon(size: int) -> bytes:
    """A small salmon elevation profile on graphite, sampled at 4x."""

    def chunk(kind: bytes, data: bytes) -> bytes:
        return pack(">I", len(data)) + kind + data + pack(">I", crc32(kind + data))

    def profile(x: float, y: float) -> bool:
        points = [(0.13, 0.69), (0.36, 0.34), (0.57, 0.61), (0.86, 0.21)]
        for (a, b), (c, d) in pairwise(points):
            dx, dy = c - a, d - b
            t = max(0, min(1, ((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy)))
            if (x - a - t * dx) ** 2 + (y - b - t * dy) ** 2 < 0.06**2:
                return True
        return False

    pixels = bytearray()
    for y in range(size):
        pixels.append(0)
        for x in range(size):
            amount = (
                sum(
                    profile((x + (i + 0.5) / 4) / size, (y + (j + 0.5) / 4) / size)
                    for i in range(4)
                    for j in range(4)
                )
                / 16
            )
            pixels.extend(
                round(bg + amount * (fg - bg)) for bg, fg in [(34, 240), (35, 110), (43, 80)]
            )
    header = pack(">IIBBBBB", size, size, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", header)
        + chunk(b"IDAT", compress(bytes(pixels)))
        + chunk(b"IEND", b"")
    )


def build(output: Path, *, firefox: bool = False) -> None:
    manifest = json.loads((ROOT / "manifest.json").read_text())
    if firefox:
        manifest["browser_specific_settings"] = {
            "gecko": {
                "id": "{2c64c485-dbd7-4f1d-bc1c-9d6ed85f4aac}",
                "data_collection_permissions": {"required": ["none"]},
            }
        }
    files = {name: (ROOT / name).read_bytes() for name in SOURCES}
    files["LICENSE"] = (ROOT.parents[1] / "LICENSE").read_bytes()
    manifest["icons"] = {str(n): f"icon-{n}.png" for n in (16, 32, 48, 128)}
    for key, name in manifest["icons"].items():
        files[name] = icon(int(key))
    files["manifest.json"] = json.dumps(manifest, indent=2).encode()
    with ZipFile(output, "x") as archive:
        for name, data in files.items():
            archive.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    parser.add_argument("--firefox", action="store_true", help="Add Firefox extension metadata")
    args = parser.parse_args()
    build(args.output, firefox=args.firefox)
