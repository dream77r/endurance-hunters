# Endurance Hunters · Telegram Mini App

[По-русски](README.ru.md)

Optional launcher for the existing public tools page. This directory contains a pure Python handler and synthetic tests. It starts no listener, stores no updates, reads no token and makes no requests. Telegram and your existing bot infrastructure still process messages. The destination is the public website inside a Telegram web view. There is no Telegram SDK, identity exchange or account linking in this handler.

## Local test

Run `python3 integrations/telegram/test_bot.py` from the repository root. Inspect button URLs without contacting Telegram. The tests check the payload only. They do not check deployment or Telegram clients.

## Morning summary without Telegram

Run `python3 integrations/telegram/bot.py`, enter `45 40 60` and press Enter. Supply three whole minute values from 0 through 1440 in order — yesterday’s plan, yesterday’s actual and today’s plan. The example shows −5 minutes yesterday and an hour planned today. Zero is a valid input. Missing values are rejected. The script prints one summary, reads no diary, saves no history and schedules no notifications.

## Private commands

Once the owner connects the handler, `/morning 45 40 60` returns the same summary. With no numbers it gives usage instructions. Do not enter names or personal details. Telegram and the bot host see the message. Use the terminal for strictly local processing. Groups cannot request summaries even when mentioning the bot.

In a private chat `/builder` returns the cycling workout builder button. An English `inline_keyboard` entry looks like this

```json
{"text":"Build a cycling workout","web_app":{"url":"https://endurance-hunters.ru/en/workouts/builder"}}
```

## Optional connection by the bot owner

1. Check that the published HTTPS pages in `bot.py` open in both languages. Choose an existing bot whose owner approves adding these commands. Preserve Telegram Login, feedback settings, command scopes, menu and any existing update transport. Never reuse login or feedback secrets here.
2. For a menu-only launch, select that bot in [BotFather](https://t.me/BotFather) with `/setmenubutton`. If replacing the current menu is acceptable, set the URL to `https://endurance-hunters.ru/en/tools` and the label to “Training tools”. This setting affects all users. It does not install a command handler.
3. For commands, call `response(update, "YourBotUsername")` from the existing verified update handler after its own commands and deep links. Supply the public username without @. A return value of None means pass through. If the bot already owns /start, preserve its response and optionally append the new buttons. Do not start another poller or replace the webhook.
4. Only after opt-in, the host can return the dictionary as an application/json webhook response. Its method is sendMessage. Telegram does not report success for this delivery mode. Preserve the host's authentication, duplicate handling and logging policy. Avoid recording message bodies.
5. If desired, merge the following entries with existing commands in BotFather via `/setcommands`. Keep a copy of the original menu and commands for rollback.

```text
start - Training tools
pace - Running pace
power - Watts per kilogram
race - Race plan
workouts - Cycling workouts
builder - Build a cycling workout
morning - Morning summary from three numbers in private chat
```

In private chats /start offers Mini App buttons for all tools and the workout builder. Groups only receive ordinary links. Other buttons are ordinary links. In groups the user must explicitly address the bot, for example /pace@YourBotUsername. Only /morning accepts arguments. Forwarded messages, ephemeral messages, bot senders and business updates are ignored. The handler uses Russian for ru and English otherwise. Only the response routing field contains the chat ID. Telegram may independently supply launch data to the web view.

[Mini Apps](https://core.telegram.org/bots/webapps) · [Inline buttons](https://core.telegram.org/bots/api#inlinekeyboardbutton) · [Webhook responses](https://core.telegram.org/bots/api#making-requests-when-getting-updates) · [Commands](https://core.telegram.org/bots/features#commands)
