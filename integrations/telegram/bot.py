"""Optional Telegram command handler. Does not read credentials or send requests."""

SITE = "https://endurance-hunters.ru"
# Fixed destinations keep message contents, Telegram user IDs and parameters out of URLs.
COMMANDS = {
    "/start": ("/tools", "Все инструменты", "All tools"),
    "/pace": ("/tools/pace", "Темп бега", "Running pace"),
    "/power": ("/tools/watts-per-kg", "Мощность на килограмм", "Watts per kilogram"),
    "/race": ("/tools/race-plan", "План на гонку", "Race plan"),
    "/builder": ("/workouts/builder", "Собрать велотренировку", "Build a cycling workout"),
    "/workouts": ("/workouts", "Велотренировки", "Cycling workouts"),
}


def morning(values: str, ru: bool = False) -> str:
    """Format anonymous minute totals. No bot or chat context is required."""
    fields = values.split()
    if len(fields) != 3 or not all(
        1 <= len(field) <= 4 and field.isascii() and field.isdigit() and int(field) <= 1440
        for field in fields
    ):
        return (
            "Укажите вчерашний план, факт и план на сегодня в минутах (0–1440)."
            if ru
            else "Enter yesterday’s plan, actual and today’s plan in minutes (0–1440)."
        ) + "\n/morning 45 40 60"
    plan, actual, today = map(int, fields)
    delta = actual - plan
    difference = f"{delta:+d}" if delta else "0"
    if ru:
        return (
            f"Утренняя сводка\nВчера по плану {plan} мин, по факту {actual} мин.\n"
            f"Разница {difference} мин.\nСегодня по плану {today} мин."
        )
    return (
        f"Morning summary\nYesterday planned {plan} min, actual {actual} min.\n"
        f"Difference {difference} min.\nToday planned {today} min."
    )


def response(update: object, username: str = "") -> dict | None:
    """Return a Bot API webhook reply for a verified Update, or None to pass it on."""
    message = update.get("message") if isinstance(update, dict) else None
    if not isinstance(message, dict) or any(
        key in message
        for key in (
            "business_connection_id",
            "forward_origin",
            "via_bot",
            "sender_chat",
            "ephemeral_message_id",
        )
    ):
        return None
    chat, sender, text = message.get("chat"), message.get("from"), message.get("text")
    if not isinstance(chat, dict) or type(chat.get("id")) is not int:
        return None
    if (
        not isinstance(sender, dict)
        or sender.get("is_bot") is not False
        or not isinstance(text, str)
    ):
        return None

    private = chat.get("type") == "private"
    head, _, values = text.strip().partition(" ")
    command, mention, target = head.partition("@")
    if command not in COMMANDS and command != "/morning":
        return None
    if command != "/morning" and values:
        return None
    if mention and (not username or target.lower() != username.lower()):
        return None
    if not private and (not mention or chat.get("type") not in ("group", "supergroup")):
        return None

    language = sender.get("language_code")
    ru = isinstance(language, str) and language.lower().split("-")[0] == "ru"
    if command == "/morning":
        if not private:
            return None
        return {"method": "sendMessage", "chat_id": chat["id"], "text": morning(values, ru)}
    base = SITE if ru else SITE + "/en"
    buttons = []
    for key, (path, russian, english) in COMMANDS.items():
        if command != "/start" and key != command:
            continue
        url = base + path
        destination = (
            {"web_app": {"url": url}} if private and key in ("/start", "/builder") else {"url": url}
        )
        buttons.append([{"text": russian if ru else english, **destination}])
    intro = (
        "Endurance Hunters · Инструменты для спортсменов без регистрации. Выберите раздел."
        if ru
        else "Endurance Hunters · Training tools without sign-up. Pick a tool."
    )
    return {
        "method": "sendMessage",
        "chat_id": chat["id"],
        "text": intro if command == "/start" else buttons[0][0]["text"],
        "reply_markup": {"inline_keyboard": buttons},
    }


if __name__ == "__main__":
    # Read minutes from stdin so they need not appear in shell history.
    import sys

    print(morning(sys.stdin.readline(128), ru=sys.argv[1:] == ["ru"]))
