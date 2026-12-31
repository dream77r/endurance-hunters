# Endurance Hunters Python SDK

[По-русски](#python-sdk-для-endurance-hunters)

Python 3.13 standard library, AGPL-3.0-only. Copy `endurance_hunters.py` into
your Python project or import from this directory. No installation or account
is needed for the offline example. Run these commands from `integrations/sdk`.

```sh
python3.13 -B example.py
python3.13 -B -m unittest discover -v
```

The example uses invented sessions. A 30-minute run and a 60-minute ride leave
30 minutes toward a manual target of 120. The ride distance is unknown. The
tests replace the HTTPS connection and never make real requests.

## Optional reads on your own self-host

Only run this code when you intentionally want to contact your own server.
Set a fixed trusted HTTPS origin in your application. Never take it from an
untrusted request. Supply an ASCII hostname or IPv4 address with an optional
port, without a path, credentials, query or fragment. The SDK connects directly
using system TLS validation, without redirects, proxies, cookies or retries.

```python
from datetime import UTC, date
from getpass import getpass
from endurance_hunters import Client

client = Client("https://journal.example")  # Replace with your own origin.
flags = client.status()  # Public GET, no credential.
week = client.week(date(2026, 1, 5), zone=UTC, token=getpass("Personal token: "))
gap = week.remaining_minutes(120)
```

Use a private terminal with hidden input. Supply only an existing personal
access token for **your own diary**, limited to **read:activities**. Keep it
out of source code, shell arguments, logs and chat. Do not use a browser
session, delegated coach token, MCP OAuth credential or JWT. The SDK checks
the PAT format and does not retain it on the client. The server determines
scope, subject, expiry and revocation and may update its token usage timestamp.
The SDK cannot verify ownership or narrow an overly broad token. It does not
request access, create tokens, read plans or wellness, or write to your diary.

- `status()` reads four flags from `GET /api/v1/public/status`.
- `week()` reads `GET /api/v1/ai/context/history` in newest-first pages of
  20, up to three pages. The server may include identifiers, activity names,
  tags, effort and stages. Only sport aggregates and coverage leave the method.
  Each request has a 10-second socket timeout and a 1 MiB response limit.
  Catch `ReadError` for refused requests and malformed responses. Invalid
  configuration, date or token format raises `ValueError`.
- `summarize(rows, monday, zone=UTC)` works offline with activity dictionaries
  like those in [example.py](example.py). Pass `covered=False` for a partial log.
  Use an aware ISO timestamp and the local Monday. A session belongs to its
  start day in the chosen zone. Repeated IDs count once. Stages are ignored.
- `covered` indicates that pagination reached the beginning of the week or
  the end of the list. An older week can be incomplete. Concurrent changes
  can shift offsets. Check `undated` separately. Each sport includes `sessions`,
  known sums `distance_m` and `duration_sec`, and their counts `distances` and
  `durations`. No known values yields `None`. Explicit zeros count.
- `remaining_minutes(target)` subtracts recorded minutes from a manually
  supplied goal. Negative means over target. It returns `None` for empty,
  partial, undated or duration-incomplete logs. This is a comparison with the
  available log and does not verify every workout was recorded.

## Python SDK для Endurance Hunters

Нужен Python 3.13 со стандартной библиотекой. Скопируйте файл
`endurance_hunters.py` в свой проект или запускайте примеры из этой папки.
Команды в начале документа запускают локальный пример и тесты с подменой
HTTPS. Учётная запись и сеть не нужны.

```python
from datetime import date, timedelta, timezone
from endurance_hunters import summarize

rows = [
    {"sport": "run", "start_at": "2026-01-04T23:30:00Z", "duration_sec": 1800, "distance_m": 5000}
]
week = summarize(rows, date(2026, 1, 5), zone=timezone(timedelta(hours=3)))
print(week.remaining_minutes(120))  # 90 минут до введённой вручную цели
```

Для работы со своим сервером укажите его доверенный адрес в примере выше.
Вызов `Client("https://journal.example").status()` отправляет запрос без
токена на `GET /api/v1/public/status`. Поддерживается HTTPS с проверкой
сертификата, доменным именем ASCII или IPv4 и необязательным портом.
Не передавайте адрес из пользовательского ввода. Переходов по редиректам,
прокси, повторных попыток и cookie нет.

Метод `week()` читает только `GET /api/v1/ai/context/history`. Передавайте
личный токен своего дневника с единственным правом **read:activities**
через скрытый ввод в личном терминале. Не используйте сессию браузера,
тренерский токен, OAuth для MCP или JWT. Не записывайте токен в код,
аргументы командной строки, логи или чат. Проверяется формат PAT. Права,
владельца и срок действия проверяет сервер, который может обновить время
последнего использования. SDK не хранит токен в клиенте, не выдаёт доступ,
не запрашивает план и показатели здоровья, не меняет дневник.

Сначала приходят новые тренировки, максимум три страницы по 20 записей.
В ответе сервера могут быть названия, идентификаторы, теги, оценки усилий
и этапы. Наружу возвращаются сводные показатели по видам спорта.
Тайм-аут операций с сокетом 10 секунд, предел ответа 1 МиБ. Ошибка чтения
вызывает `ReadError`, неверные параметры вызывают `ValueError`.

Неделя начинается в понедельник по указанному часовому поясу. Дата старта
определяет день занятия. Повторяющиеся ID считаются один раз, вложенные
этапы пропускаются. Для неполной локальной выборки задайте `covered=False`.
При чтении с сервера `covered` показывает, дошли ли до начала недели или конца
списка. Во время параллельных изменений границы страниц могут сдвигаться.
Проверьте отдельно число записей без даты в `undated`. Для каждого вида
спорта доступны число занятий `sessions`, известные суммы в метрах
`distance_m` и секундах `duration_sec`, количество значений `distances`
и `durations`. Нет значений — сумма равна `None`. Явный ноль учитывается.

Если время известно для всех занятий, `remaining_minutes()` возвращает цель
минус фактическое время. Отрицательное значение означает превышение цели.
Для пустой или неполной выборки и записей без даты результат равен `None`.
Сравнение учитывает только внесённые в дневник занятия.
