"""Only synthetic Telegram updates, no network or credentials."""

import json
import unittest

from bot import response


def update(text, language="ru", chat="private"):
    return {
        "message": {
            "chat": {"id": 123456, "type": chat},
            "from": {"is_bot": False, "language_code": language, "first_name": "Example"},
            "text": text,
        }
    }


class BotTests(unittest.TestCase):
    def test_localized_links(self):
        for language, prefix in [("ru-RU", ""), ("en", "/en"), ("de", "/en")]:
            for cmd, path in {
                "/pace": "/tools/pace",
                "/power": "/tools/watts-per-kg",
                "/race": "/tools/race-plan",
                "/workouts": "/workouts",
            }.items():
                reply = response(update(cmd, language))
                self.assertEqual(reply["method"], "sendMessage")
                self.assertEqual(reply["chat_id"], 123456)
                rows = reply["reply_markup"]["inline_keyboard"]
                self.assertEqual(rows[0][0]["url"], "https://endurance-hunters.ru" + prefix + path)
                self.assertNotIn("Example", json.dumps(reply))
                self.assertNotIn("123456", json.dumps(rows))
                self.assertNotIn("web_app", json.dumps(rows))

    def test_start(self):
        for language, prefix in [("ru", ""), ("en", "/en")]:
            reply = response(update("/start", language))
            buttons = [row[0] for row in reply["reply_markup"]["inline_keyboard"]]
            self.assertEqual(
                buttons[0]["web_app"], {"url": "https://endurance-hunters.ru" + prefix + "/tools"}
            )
            self.assertEqual(len(buttons), 6)
            self.assertEqual("регистрации" in reply["text"], language == "ru")

    def test_builder_launches_only_in_private_chats(self):
        for language, prefix in [("ru", ""), ("en", "/en")]:
            url = "https://endurance-hunters.ru" + prefix + "/workouts/builder"
            payload = response(update("/builder", language))
            button = payload["reply_markup"]["inline_keyboard"][0][0]
            self.assertEqual(button["web_app"], {"url": url})
            self.assertNotIn("url", button)
            for chat in ["group", "supergroup"]:
                payload = response(update("/builder@Example_bot", language, chat), "Example_bot")
                button = payload["reply_markup"]["inline_keyboard"][0][0]
                self.assertEqual(button["url"], url)
                self.assertNotIn("web_app", button)

    def test_morning_summary(self):
        for language, title in [("ru", "Утренняя сводка"), ("en", "Morning summary")]:
            payload = response(update("/morning 45 40 60", language))
            self.assertIn(title, payload["text"])
            self.assertIn("-5", payload["text"])
            self.assertIn("60", payload["text"])
            self.assertNotIn("Example", payload["text"])
            self.assertNotIn("123456", payload["text"])
            self.assertNotIn("reply_markup", payload)
        self.assertIn("+12", response(update("/morning 0 12 0"))["text"])
        self.assertIn("-45", response(update("/morning 45 0 30"))["text"])

    def test_morning_inputs_are_private_and_bounded(self):
        for chat in ["group", "supergroup"]:
            msg = update("/morning@Example_bot 30 40 20", chat=chat)
            self.assertIsNone(response(msg, "Example_bot"))
        for suffix in ["", " 10 25", " 1 2 3 4", " 1 -2 3", " 25 30 1441", " 30 20 Example"]:
            msg = response(update("/morning" + suffix, "en"))
            self.assertIn("/morning 45 40 60", msg["text"])
            self.assertNotIn("Example", msg["text"])
            self.assertNotIn("reply_markup", msg)

    def test_only_explicit_mentions_in_groups(self):
        msg = update("/start", chat="supergroup")
        self.assertIsNone(response(msg, "Example_bot"))
        msg["message"]["text"] = "/start@example_BOT"
        self.assertIsNone(response(msg, "another_bot"))
        self.assertIsNone(response(msg))
        payload = response(msg, "Example_bot")
        self.assertNotIn("web_app", json.dumps(payload))
        self.assertIn("/tools", json.dumps(payload))

    def test_ignores_unsolicited_and_reserved_messages(self):
        for msg in [
            None,
            {},
            {"message": None},
            {"message": {"chat": []}},
            update(None),
            update("/start secret"),
            update("/unknown"),
            update("/pace 123"),
            update("/start", chat="channel"),
            update("/start@other_bot"),
            {"edited_message": update("/race")["message"]},
        ]:
            self.assertIsNone(response(msg))
        for field, value in [
            ("from", {"is_bot": True}),
            ("business_connection_id", "sample"),
            ("ephemeral_message_id", "sample"),
            ("forward_origin", {}),
            ("via_bot", {}),
            ("chat", {"type": "private"}),
        ]:
            msg = update("/pace")
            msg["message"][field] = value
            self.assertIsNone(response(msg))


if __name__ == "__main__":
    unittest.main()
