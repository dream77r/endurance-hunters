# Endurance Hunters

Review a training week in English or Russian. Supply anonymous workout rows
in chat or explicitly ask Claude to read your connected [training diary](https://endurance-hunters.ru/en/).
Try “Read my Endurance Hunters diary for last week in UTC and total hours by sport.”
Compare planned and completed workouts by pasting both lists. Three more skills
calculate running pace, cycling watts per kilogram and triathlon splits from
numbers in chat. These skills offer no medical advice.

## Optional diary access

Connect the Endurance Hunters server through your client's OAuth screen.
The weekly summary needs only `read:activities`. Check the permissions
before connecting. If offered broader access than you want, cancel and use
anonymous rows. Never paste passwords or access tokens in chat.

Claude sends pagination parameters to `https://endurance-hunters.org/api/mcp`
and receives activity pages. They can include identifiers, names, timestamps,
sports, durations, distances, stage details, tags and effort ratings, including
records outside the selected week. Only connect if you consent to sharing
these records with Claude. Other permissions can expose wellness and plan data
or allow pending proposals. None of the skills require those permissions.
The plugin includes no local programs or hooks.

## По-русски

Для итогов недели можно передать обезличенный список занятий в чат.
Чтобы прочитать [дневник](https://endurance-hunters.ru/), явно попросите об
этом и проверьте права на экране OAuth. Для сводки достаточно `read:activities`.
Claude получит страницы истории тренировок, включая названия, даты, теги
и оценки усилий. В них могут быть записи за пределами недели. Если вы
не хотите передавать эти данные, отмените подключение.

[Privacy](https://endurance-hunters.ru/en/privacy) ·
[Support](https://endurance-hunters.ru/en/ai#support) ·
[Source](https://github.com/dream77r/endurance-hunters)
