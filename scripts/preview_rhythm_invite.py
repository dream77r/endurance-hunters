#!/usr/bin/env python3
# ruff: noqa: E501
"""Write synthetic local previews for the rhythm invitation template.

No database, network, email client or messenger is touched.  The same
``build_invite_data`` structure feeds the email, Telegram and in-app files.
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import date
from html import escape
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "apps" / "api"))

from endurance_api.services import challenge_invites  # noqa: E402


def _in_app_shell(data: dict[str, object]) -> str:
    levels = data["levels"]
    assert isinstance(levels, list)
    level_rows = "".join(
        '<li class="level">'
        f'<span class="badge">{escape(str(item["days"]))}</span>'
        f'<span><b>{escape(item["name"])}</b><small>{escape(item["threshold"])} · {escape(item["reward"])}</small></span>'
        "</li>"
        for item in levels
    )
    dates = data["dates"]
    cta = data["cta"]
    assert isinstance(dates, dict) and isinstance(cta, dict)
    lang = escape(str(data["locale"]))
    return f"""<!doctype html>
<html lang="{lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{escape(str(data["title"]))}</title>
<style>
:root {{ --bg:#fff; --subtle:#f4f4f7; --border:#eaeaef; --ink:#22232b; --ink2:#585a66; --ink3:#8a8c99; --salmon:#f06e50; --deep:#d85639; --blush:#fdedec; }}
* {{ box-sizing:border-box; }}
body {{ margin:0; background:#e9e9ee; color:var(--ink); font-family:"JetBrains Mono",ui-monospace,Consolas,monospace; }}
main {{ max-width:560px; margin:28px auto; padding:0 14px 28px; }}
.preview-note {{ margin:0 0 10px; padding:10px 12px; border:1px dashed #c9cad3; border-radius:12px; color:var(--ink2); font-size:11px; background:#fff; }}
.hero {{ border:1px solid var(--border); border-radius:20px; padding:26px 22px; background:radial-gradient(120% 90% at 100% 0%,var(--blush) 0%,transparent 46%),linear-gradient(180deg,var(--bg),var(--subtle)); box-shadow:inset 0 4px 0 var(--salmon); }}
.kicker {{ margin:0 0 12px; font-size:11px; letter-spacing:.08em; text-transform:uppercase; color:var(--ink3); }}
h1 {{ margin:0; font-size:clamp(38px,11vw,58px); line-height:.95; letter-spacing:-.08em; }}
.dates {{ margin:12px 0 0; font-size:14px; color:var(--ink2); }}
.headline {{ margin:22px 0 0; font-size:19px; font-weight:700; }}
.rule {{ margin:8px 0 0; font-size:13px; line-height:1.55; color:var(--ink2); }}
.levels {{ list-style:none; margin:22px 0 0; padding:0; display:grid; gap:8px; }}
.level {{ display:grid; grid-template-columns:48px 1fr; gap:10px; align-items:center; padding:10px 12px; border:1px solid var(--border); border-radius:14px; background:var(--bg); }}
.level .badge {{ display:grid; place-items:center; width:44px; height:44px; border-radius:50%; background:var(--blush); border:2px solid var(--salmon); color:var(--deep); font-size:20px; font-weight:800; }}
.level b {{ display:block; font-size:14px; }}
.level small {{ display:block; margin-top:3px; color:var(--ink2); font-size:11px; line-height:1.4; }}
.cta {{ display:inline-block; margin-top:22px; padding:14px 22px; border-radius:13px; background:var(--salmon); color:#fff; font-size:14px; font-weight:700; text-decoration:none; box-shadow:0 6px 18px rgb(240 110 80 / .28); }}
.privacy {{ margin:22px 0 0; padding-top:14px; border-top:1px solid var(--border); color:var(--ink3); font-size:11px; line-height:1.55; }}
.footer {{ margin:10px 0 0; color:var(--ink3); font-size:11px; }}
</style>
</head>
<body>
<main>
<p class="preview-note">Synthetic in-app preview · no messages are sent · source of truth: challenge_invites.build_invite_data</p>
<article class="hero">
<p class="kicker">{escape(str(data["kicker"]))}</p>
<h1>{escape(str(data["title"]))}</h1>
<p class="dates">{escape(str(dates["label"]))}</p>
<p class="headline">{escape(str(data["headline"]))}</p>
<p class="rule">{escape(str(data["rule"]))}</p>
<ol class="levels">{level_rows}</ol>
<a class="cta" href="{escape(str(cta["url"]), quote=True)}">{escape(str(cta["label"]))} →</a>
<p class="privacy">{escape(str(data["privacy"]))}</p>
<p class="footer">{escape(str(data["footer"]))}</p>
</article>
</main>
</body>
</html>"""


def _telegram_shell(data: dict[str, object], rendered: str) -> str:
    lang = escape(str(data["locale"]))
    body = rendered.replace("\n", "<br>")
    return f"""<!doctype html>
<html lang="{lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Telegram preview · {escape(str(data["title"]))}</title>
<style>
body {{ margin:0; padding:26px 14px; background:#dfe9f0; font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; }}
.chat {{ max-width:520px; margin:0 auto; }}
.note {{ margin:0 0 10px; color:#52606d; font-size:11px; text-align:center; }}
.bubble {{ padding:13px 15px; border-radius:16px 16px 16px 4px; background:#fff; box-shadow:0 1px 2px rgb(0 0 0 / .12); font-size:14px; line-height:1.55; color:#1f2933; overflow-wrap:anywhere; }}
.bubble b {{ font-weight:700; }}
.bubble a {{ color:#1d87c6; font-weight:700; }}
</style>
</head>
<body>
<div class="chat">
<p class="note">Synthetic Telegram HTML preview · HTML parse_mode · no message is sent or queued</p>
<div class="bubble">{body}</div>
</div>
</body>
</html>"""


def write_previews(out: Path) -> list[Path]:
    out.mkdir(parents=True, exist_ok=True)
    written: list[Path] = []
    for locale in ("ru", "en"):
        data = challenge_invites.build_invite_data(
            locale=locale,
            title="Войти в ритм" if locale == "ru" else "Find your rhythm",
            starts_on=date(2027, 1, 1),
            ends_on=date(2027, 1, 10),
            timezone="Europe/Moscow",
            levels=[3, 5, 7],
            url="https://example.org/community?goal=synthetic-ritm",
            pilot=True,
        )
        rendered = challenge_invites.render_invitation(data)
        files = {
            f"email-{locale}.html": rendered["email"]["html"],
            f"email-{locale}.txt": rendered["email"]["text"] + "\n",
            f"telegram-{locale}.html": _telegram_shell(data, rendered["telegram"]["text"]),
            f"in-app-{locale}.html": _in_app_shell(rendered["in_app"]),
            f"data-{locale}.json": json.dumps(data, ensure_ascii=False, indent=2) + "\n",
        }
        for name, content in files.items():
            path = out / name
            path.write_text(content, encoding="utf-8")
            written.append(path)
    links = "\n".join(
        f'<li><a href="{name}">{name}</a></li>'
        for name in (
            "in-app-ru.html", "in-app-en.html", "email-ru.html", "email-en.html",
            "telegram-ru.html", "telegram-en.html", "email-ru.txt", "email-en.txt",
        )
    )
    index = f"""<!doctype html>
<html lang="ru"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Войти в ритм · локальный предпросмотр</title>
<style>body{{font-family:ui-monospace,monospace;max-width:42rem;margin:2rem auto;padding:0 1rem;color:#22232b}}
li{{margin:.5rem 0}} a{{color:#d85639}} .note{{color:#585a66;font-size:.85rem}}</style></head>
<body><h1>Войти в ритм · предпросмотр приглашения</h1>
<p class="note">Только синтетика. Ни одно письмо или сообщение не отправляется. Одна структура данных: in-app, email HTML/text, Telegram HTML.</p>
<ul>{links}</ul></body></html>
"""
    index_path = out / "index.html"
    index_path.write_text(index, encoding="utf-8")
    written.append(index_path)
    return written


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=Path("/tmp/ritm-preview"))
    args = parser.parse_args()
    for path in write_previews(args.out):
        print(path)


if __name__ == "__main__":
    main()
