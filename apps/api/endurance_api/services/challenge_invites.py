"""Reusable challenge invitation text and layouts. Rendering only; never sends.

One locale-specific data structure feeds the email HTML, its plain-text
fallback, the Telegram HTML message and the in-app preview payload.  Nothing
here reads athlete data, includes routes/wellness fields, or touches a network
client.  Callers decide if and when an approved invitation is delivered.
"""

from __future__ import annotations

from datetime import date
from html import escape
from typing import Any

LOCALES = ("ru", "en")

_MONTHS_RU = (
    "января", "февраля", "марта", "апреля", "мая", "июня",
    "июля", "августа", "сентября", "октября", "ноября", "декабря",
)
_MONTHS_EN = (
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
)
_LEVEL_NAMES = {
    "ru": {3: "Первый шаг", 5: "Ровный ритм", 7: "Неделя в ритме"},
    "en": {3: "First step", 5: "Steady rhythm", 7: "A week in rhythm"},
}


def _days_label(days: int, locale: str) -> str:
    if locale == "en":
        return f"{days} {'day' if days == 1 else 'days'}"
    if days % 10 == 1 and days % 100 != 11:
        word = "день"
    elif days % 10 in (2, 3, 4) and days % 100 not in (12, 13, 14):
        word = "дня"
    else:
        word = "дней"
    return f"{days} {word}"


def _date_label(starts_on: date, ends_on: date, locale: str) -> str:
    months = _MONTHS_RU if locale == "ru" else _MONTHS_EN
    start_day, end_day = starts_on.day, ends_on.day
    if starts_on == ends_on:
        return f"{start_day} {months[starts_on.month - 1]} {starts_on.year}"
    if starts_on.month == ends_on.month and starts_on.year == ends_on.year:
        return f"{start_day}–{end_day} {months[starts_on.month - 1]} {starts_on.year}"
    if starts_on.year == ends_on.year:
        return (
            f"{start_day} {months[starts_on.month - 1]} – "
            f"{end_day} {months[ends_on.month - 1]} {starts_on.year}"
        )
    return (
        f"{start_day} {months[starts_on.month - 1]} {starts_on.year} – "
        f"{end_day} {months[ends_on.month - 1]} {ends_on.year}"
    )


def build_invite_data(
    *,
    locale: str,
    title: str,
    starts_on: date,
    ends_on: date,
    timezone: str,
    levels: list[int] | tuple[int, ...],
    url: str,
    pilot: bool = False,
) -> dict[str, Any]:
    """The single source for every invitation channel in ``ru`` or ``en``."""
    if locale not in LOCALES:
        raise ValueError("Unsupported locale")
    ru = locale == "ru"
    days_list = sorted(set(int(day) for day in levels))
    names = _LEVEL_NAMES[locale]
    level_items: list[dict[str, Any]] = []
    for days in days_list:
        threshold = _days_label(days, locale)
        name = names.get(days) or (
            f"Уровень {days}" if ru else f"Level {days}"
        )
        level_items.append({
            "days": days,
            "name": name,
            "threshold": threshold,
            "reward": (
                f"Цифровой бейдж «{name}»" if ru else f"Digital badge “{name}”"
            ),
            "badge": f"rhythm-{days}",
        })
    dates = _date_label(starts_on, ends_on, locale)
    base = {
        "locale": locale,
        "kicker": (
            "Endurance Hunters · сезонный челлендж" if ru
            else "Endurance Hunters · seasonal challenge"
        ),
        "title": title,
        "dates": {
            "starts_on": starts_on.isoformat(),
            "ends_on": ends_on.isoformat(),
            "label": dates,
            "timezone": timezone,
        },
        "headline": "Один день — один балл." if ru else "One day, one point.",
        "rule": (
            "Считаем разные дни с тренировкой. Часы и число тренировок в один день не важны. "
            "Дни отдыха — часть плана."
            if ru else
            "We count distinct training days. Hours and multiple sessions in one day "
            "do not matter. Rest days are part of the plan."
        ),
        "levels": level_items,
        "cta": {
            "label": "Войти в ритм" if ru else "Find your rhythm",
            "url": url,
        },
        "privacy": (
            "Здесь только даты и ступени. Ваши тренировки, GPS, сон и здоровье не показываются."
            if ru else
            "Only dates and levels are here. Your workouts, GPS, sleep and health stay private."
        ),
        "footer": "Endurance Hunters · " + dates,
        "pilot": pilot,
    }
    return base


def _level_rows_html(data: dict[str, Any]) -> str:
    rows: list[str] = []
    for item in data["levels"]:
        days = escape(str(item["days"]))
        rows.append(
            "<tr>"
            "<td style=\"width:58px;padding:0 12px 10px 0;vertical-align:top;\">"
            "<div style=\"width:48px;height:48px;border-radius:50%;background:#FDEDEC;"
            "border:2px solid #F06E50;color:#D85639;font:700 20px/44px 'JetBrains Mono',"
            "Consolas,monospace;text-align:center;\">"
            f"{days}</div></td>"
            "<td style=\"padding:0 0 10px;vertical-align:top;\">"
            f"<div style=\"font:700 16px/1.25 'JetBrains Mono',Consolas,monospace;color:#22232B;\">"
            f"{escape(item['name'])}</div>"
            f"<div style=\"font:400 12px/1.45 'JetBrains Mono',Consolas,monospace;color:#585A66;\">"
            f"{escape(item['threshold'])} · {escape(item['reward'])}</div>"
            "</td></tr>"
        )
    return "".join(rows)


def render_email_html(data: dict[str, Any]) -> str:
    title = escape(data["title"])
    kicker = escape(data["kicker"])
    dates = escape(data["dates"]["label"])
    headline = escape(data["headline"])
    rule = escape(data["rule"])
    privacy = escape(data["privacy"])
    footer = escape(data["footer"])
    cta_label = escape(data["cta"]["label"])
    cta_url = escape(data["cta"]["url"], quote=True)
    lang = escape(data["locale"])
    table = 'role="presentation" cellspacing="0" cellpadding="0" border="0"'
    mono = "'JetBrains Mono',Consolas,monospace"
    lines = [
        "<!doctype html>",
        f'<html lang="{lang}">',
        "<head>",
        '<meta charset="utf-8">',
        '<meta name="viewport" content="width=device-width, initial-scale=1">',
        '<meta name="color-scheme" content="light">',
        f"<title>{title}</title>",
        "<style>",
        "@media only screen and (max-width: 620px) {",
        "  .pad { padding: 24px 18px !important; }",
        "  .title { font-size: 32px !important; line-height: 1.05 !important; }",
        "  .cta a { display: block !important; text-align: center; }",
        "}",
        "</style>",
        "</head>",
        '<body style="margin:0;padding:0;background:#F4F4F7;">',
        '<div style="display:none;max-height:0;overflow:hidden;opacity:0;">'
        f"{headline} {dates}</div>",
        f"<table {table} width=\"100%\" style=\"background:#F4F4F7;\">",
        '<tr><td align="center" style="padding:28px 14px;">',
        f"<table {table} width=\"600\" "
        'style="width:100%;max-width:600px;background:#FFFFFF;border:1px solid #EAEAEF;'
        'border-radius:18px;overflow:hidden;">',
        '<tr><td style="height:6px;background:#F06E50;font-size:0;line-height:0;">'
        "&nbsp;</td></tr>",
        '<tr><td class="pad" style="padding:34px 36px 30px;font-family:' + mono + ';">',
        '<p style="margin:0 0 14px;font-size:11px;letter-spacing:.08em;'
        f'text-transform:uppercase;color:#8A8C99;">{kicker}</p>',
        '<h1 class="title" style="margin:0;font-size:46px;line-height:1.02;'
        f'letter-spacing:-.06em;font-weight:700;color:#22232B;">{title}</h1>',
        '<p style="margin:14px 0 0;font-size:14px;line-height:1.5;'
        f'color:#585A66;">{dates}</p>',
        '<p style="margin:22px 0 0;font-size:19px;line-height:1.35;'
        f'font-weight:700;color:#22232B;">{headline}</p>',
        '<p style="margin:8px 0 0;font-size:13px;line-height:1.55;'
        f'color:#585A66;">{rule}</p>',
        f"<table {table} width=\"100%\" "
        'style="margin-top:24px;border-collapse:collapse;">',
        _level_rows_html(data),
        "</table>",
        f'<table {table} class="cta" style="margin-top:14px;">',
        '<tr><td style="border-radius:13px;background:#F06E50;">',
        f'<a href="{cta_url}" style="display:inline-block;padding:14px 22px;'
        f"font:700 14px/1.2 {mono};color:#FFFFFF;text-decoration:none;"
        f'border-radius:13px;">{cta_label} →</a>',
        "</td></tr>",
        "</table>",
        '<p style="margin:22px 0 0;padding-top:16px;border-top:1px solid #EAEAEF;'
        f'font-size:11px;line-height:1.55;color:#8A8C99;">{privacy}</p>',
        '<p style="margin:10px 0 0;font-size:11px;line-height:1.5;'
        f'color:#8A8C99;">{footer}</p>',
        "</td></tr>",
        "</table>",
        "</td></tr>",
        "</table>",
        "</body>",
        "</html>",
    ]
    return "\n".join(lines)

def render_email_text(data: dict[str, Any]) -> str:
    levels = "\n".join(
        f"- {item['threshold']} — {item['name']} ({item['reward']})"
        for item in data["levels"]
    )
    return "\n\n".join([
        data["title"],
        data["dates"]["label"],
        data["headline"],
        data["rule"],
        levels,
        f"{data['cta']['label']}: {data['cta']['url']}",
        data["privacy"],
        data["footer"],
    ])


def render_telegram_html(data: dict[str, Any]) -> str:
    levels = "\n".join(
        f"<b>{escape(item['threshold'])}</b> · {escape(item['name'])} — {escape(item['reward'])}"
        for item in data["levels"]
    )
    return "\n".join([
        f"<b>{escape(data['title'])}</b>",
        escape(data["dates"]["label"]),
        "",
        f"<b>{escape(data['headline'])}</b>",
        escape(data["rule"]),
        "",
        levels,
        "",
        f"<a href=\"{escape(data['cta']['url'], quote=True)}\">{escape(data['cta']['label'])}</a>",
        "",
        f"<i>{escape(data['privacy'])}</i>",
    ])


def render_in_app(data: dict[str, Any]) -> dict[str, Any]:
    """The in-app preview receives the same fields, not a separate copy."""
    return {
        "locale": data["locale"],
        "kicker": data["kicker"],
        "title": data["title"],
        "dates": data["dates"],
        "headline": data["headline"],
        "rule": data["rule"],
        "levels": data["levels"],
        "cta": data["cta"],
        "privacy": data["privacy"],
        "footer": data["footer"],
        "pilot": data["pilot"],
    }


def render_invitation(data: dict[str, Any]) -> dict[str, Any]:
    """Render every preview channel; no transport is imported or called."""
    subject = f"{data['title']} · {data['dates']['label']}"
    return {
        "locale": data["locale"],
        "data": data,
        "in_app": render_in_app(data),
        "email": {
            "subject": subject,
            "html": render_email_html(data),
            "text": render_email_text(data),
        },
        "telegram": {
            "text": render_telegram_html(data),
            "parse_mode": "HTML",
            "disable_web_page_preview": True,
        },
    }
