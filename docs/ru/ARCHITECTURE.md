# ARCHITECTURE.ru.md — Endurance Hunters

[English version](../../ARCHITECTURE.md)

Монорепозиторий Open-Core платформы для циклических видов спорта.
Открытое ядро — AGPL-3.0-only; закрытый облачный контур `/ee` подключается
только через `ExtensionRegistry` и никогда не импортируется ядром.

## 1. Схема репозитория

```
endurance-hunters/
├── apps/
│   ├── web/                     React 19 + TypeScript + Vite PWA (статика за Caddy)
│   └── api/                     Python 3.13 + FastAPI (единственный процесс API)
│       └── endurance_api/
│           ├── main.py          FastAPI-приложение, GET /api/v1/health
│           ├── worker.py        воркер очереди PostgreSQL (без Redis)
│           ├── core/
│           │   └── extensions.py ExtensionRegistry + типизированные порты /ee
│           ├── models/          пользователи, тренеры, активности, очередь
│           ├── routers/         activities и integrations
│           └── services/        ingestion, storage, worker_queue, intervals_bridge
├── crates/
│   └── endurance-core/          Rust + PyO3, компилируется в endurance_core.so
├── deploy/
│   ├── Caddyfile                reverse proxy → api, статика → web
│   ├── Dockerfile.api           multi-stage: Rust wheel → Python runtime
│   └── Dockerfile.web           multi-stage: pnpm build → caddy:2-alpine
├── scripts/verify.sh            единый вахтёр Rust + Python + Web
├── docker-compose.yml           db + api + caddy, redis в profile cloud
├── pyproject.toml               uv-проект, Python 3.13, maturin
└── Cargo.toml                   workspace с crates/endurance-core
```

## 2. Слои и поток данных

```
Браузер / PWA
   │ HTTPS (REST + WebSocket + MCP)
   ▼
HTTPS-прокси на хосте
   │ HTTP через 127.0.0.1
   ▼
Caddy ──/api/*──▶ FastAPI (apps/api)
                    │  прямые вызовы Python-функций
                    ▼
              endurance_core (Rust cdylib через PyO3, abi3-py313)
              ├─ .fit/.gpx/.tcx декодер и кодер (rustyfit, BSD-3-Clause)
              ├─ обрезка Privacy Zones до публикации GPS
              ├─ физиология 1 Гц: TSS, CTL/ATL/TSB, MMP, W'_bal, Durability
              └─ экспорт .zwo / .erg / .mrc / .ics
                    │
                    ▼
        PostgreSQL 17 + TimescaleDB
        ├─ операционные таблицы (UUIDv7)
        ├─ гипертаблицы потоков 1 Гц
        └─ фоновая очередь на SELECT ... FOR UPDATE SKIP LOCKED
```

- **Rust-ядро** не знает про БД, сеть и HTTP: только чистые детерминированные
  функции с unit-тестами. Это позволяет держать математику 1 Гц быстрой и
  безопасной, а также собирать wheel без Python-зависимостей.
- **Python API** владеет транзакциями, авторизацией, очередью и REST/MCP.
  Тяжёлые вычисления делегируются в `endurance_core`.
- **Web** — статическая сборка Vite; Caddy раздаёт её и проксирует `/api/*`.
- **Redis не обязателен** в self-host: очередь строится на PostgreSQL
  `SKIP LOCKED`. Redis включается только профилем `cloud` для облачных задач.

### Публичные страницы и личный дневник

Команда `corepack pnpm build` в `apps/web` создаёт главную, библиотеку, инструменты и виджеты, велотренировки, конструктор, руководства, перечень интеграций, инструкцию по подключению ИИ и политику конфиденциальности на русском и английском из React-компонентов и переводов. Сборка не обращается к данным спортсменов. Caddy отдаёт 106 готовых документов, статические файлы и оболочку приложения по явному списку маршрутов. Неизвестные адреса возвращают 404. Страницы челленджей и тренеров получают `noindex`. Доступ к данным проверяет API независимо от правил для роботов.

Новые маршруты заданы в `apps/web/src/resources.ts`. При добавлении страницы обновите также список Caddy и разрешённые пути в `scripts/public_referrals.py`. Скрипт получает существующие журналы в формате JSON из стандартного ввода и выводит только путь, группу источника и число успешных GET. Он не включает сбор журналов. В число запросов попадают роботы и повторы.

Расчёты, карточки PNG и экспорт тренировок выполняются в браузере. Виджет для внешнего сайта состоит из изолированного `iframe srcdoc` с локальным скриптом и без сетевых разрешений. Сам дневник по-прежнему нельзя открыть во фрейме. В ссылках на примеры стартов используются только названия сценариев после символа `#`.

Сервер MCP фильтрует список инструментов по правам и повторно проверяет доступ при вызове. Для сведений о здоровье и просмотра уже запланированных тренировок нужны отдельные права чтения.

По умолчанию самостоятельная установка получает `noindex` без карты сайта. Только для публичной сборки задайте `VITE_PUBLIC_ORIGIN` в окружении Compose или веб-сборки. Укажите HTTPS-адрес без пути и завершающего слеша. После смены домена нужна пересборка. В карту сайта входят только эти 106 публичных URL. Для поисковых роботов публичные страницы открыты, для GPTBot действует запрет. Для локальной проверки HTTP запустите `node scripts/check-public.mjs` из `apps/web` с тем же окружением и Caddy в PATH.

Для официальных доменов Endurance Hunters сборка Docker по умолчанию указывает на публичный домен .ru независимо от адреса авторизации.

## 3. Open-Core граница: `ExtensionRegistry`

Закрытые возможности описываются портами (Protocol) в
`apps/api/endurance_api/core/extensions.py`:

| Порт | Назначение | Self-host по умолчанию |
| :--- | :--- | :--- |
| `OAuthRelayPort` | 1-click OAuth-релей к Garmin/Wahoo/COROS/Oura/WHOOP | `None`: импорт файлов, свои ключи |
| `BillingAndPayoutPort` | подписки и агентские выплаты тренерам | `None`: оплата вне платформы |
| `ManagedAICoachPort` | встроенный облачный ИИ-тренер | `None`: свой ключ / MCP |
| `GlobalAntiCheatPort` | глобальные лиги и античит | `None`: локальные правила |

`ExtensionRegistry` — dataclass с полями `None` по умолчанию. Облачный контур
`/ee` при старте регистрирует свои адаптеры; ядро проверяет наличие порта и
деградирует без исключений. Так AGPL-код не содержит закрытой логики и не
ломается без `/ee`.

## 4. Docker-стек и бюджет памяти (< 500 МБ RAM в простое)

| Сервис | Образ | `mem_limit` | Роль |
| :--- | :--- | ---: | :--- |
| `db` | `timescale/timescaledb:latest-pg17` | 256 МБ | PostgreSQL + TimescaleDB, `shared_buffers=128MB` |
| `api` | `deploy/Dockerfile.api` | 176 МБ | FastAPI + встроенный `endurance_core` |
| `caddy` | `deploy/Dockerfile.web` | 48 МБ | HTTP reverse proxy + статика PWA |
| `redis` | `redis:7-alpine`, `profiles: ["cloud"]` | 64 МБ | только облако, в self-host не стартует |

Потолки в сумме — 480 МБ без Redis. `docker compose up` поднимает только
`db`, `api`, `caddy`; `docker compose --profile cloud up` добавляет Redis.

## 5. Ключевые решения

- **PyO3 + abi3-py313:** ядро собирается как `cdylib` под стабильный ABI CPython
  3.13, поэтому wheel работает без пересборки под минорные версии Python.
  Фича `extension-module` включается только при сборке колеса (maturin), а
  `cargo test` линкуется с libpython — оба сценария зелёные.
- **Единый вахтёр `./scripts/verify.sh`:** Rust + Python + TypeScript в одной
  команде, exit code 0 — обязательное условие сдачи задачи.
- **UUIDv7 на всех сущностях:** задел под будущую федерацию и распределённые
  события; старшие 48 бит хранят Unix-время в миллисекундах. Внутри миллисекунды порядок произволен.
- **Оригинал активности неизменяем:** каждый файл `.fit`/`.gpx`/`.tcx` хранится
  с `sha256`; дедупликация привязывает второй источник к одной `Activity`, а не
  удваивает недельный объём.
- **Разделение «личный дневник ≠ публичная карточка»:** публичные поля
  выбираются явно, GPS обрезается в Rust до сохранения публичной геометрии.

## 6. Локальный запуск

Для Web нужен Node.js 22 с Corepack. Версия pnpm задана в `apps/web/package.json`.
При обновлении Web-lock pnpm выбирает релизы, которым исполнилось 24 часа.
Docker, локальный хук и CI устанавливают зависимости из того же lock-файла
с проверкой возраста пакетов.

```bash
uv sync
uv run maturin develop --manifest-path crates/endurance-core/Cargo.toml
(cd apps/web && corepack pnpm install --frozen-lockfile)
./scripts/verify.sh
# DATABASE_URL указывает на выделенную БД PostgreSQL 17 с доступным TimescaleDB.
uv run --no-sync alembic -c apps/api/alembic.ini upgrade head
uv run --no-sync uvicorn endurance_api.main:app --app-dir apps/api --reload
(cd apps/web && corepack pnpm dev)
```

Docker:

```bash
cp .env.example .env
# Задайте разные значения POSTGRES_PASSWORD и SECRET_KEY (openssl rand -hex 32).
# Compose подставит пароль в DATABASE_URL из шаблона. Настройте вход.
docker compose up --build
```

Локально откройте `http://localhost:8080`. Compose публикует HTTP только на
`127.0.0.1`. Переменная `HTTP_PORT` меняет номер порта. Для изоляции порта
от соседних машин в той же сети используйте Docker Engine 28 или новее.
[Публикация портов Docker](https://docs.docker.com/engine/network/port-publishing/)

Для внешнего доступа направьте DNS своего домена на хост и настройте на нём
HTTPS-прокси. Например, в конфигурации **Caddy на хосте** укажите свой домен
и локальный порт из `.env`:

```caddyfile
sport.example.org {
    reverse_proxy 127.0.0.1:8080
}
```

Направьте внешние порты 443 и 80 на этот прокси. Он получает сертификат,
обслуживает приложение по HTTPS и перенаправляет обычные HTTP-запросы на
HTTPS. Оставьте `HTTP_PORT` доступным только на loopback, в том числе в
правилах NAT. Для этого примера в `.env` нужны
`WEBAUTHN_RP_ID=sport.example.org` и `WEBAUTHN_ORIGIN=https://sport.example.org`.
[HTTPS с Caddy](https://caddyserver.com/docs/quick-starts/reverse-proxy)

## 7. Проверка перед отправкой в GitHub

Для открытой разработки подключите проверки по [инструкции](CONTRIBUTING.md).
Перед коммитом проверяется индекс, перед отправкой — история каждой ветки.
Для main дополнительно нужны чистое дерево и успешный запуск `./scripts/verify.sh`.

В открытом репозитории GitHub Actions читает `.github/workflows/ci.yml`.
Проверяются история, исходники, сборка Web и импорт Python-пакета на Linux и macOS.
Задания используют права чтения и не сохраняют токен checkout.

## 8. База, вход и доступ к личному дневнику

Процесс API в Compose запускает Alembic перед Uvicorn. При запуске из shell
экспортируйте переменные из своей конфигурации. Для первоначальной миграции
роль PostgreSQL должна иметь права создать расширение TimescaleDB и объекты схемы.
Миграция `0001` создаёт пользователей, связи тренеров, подтверждения почты,
запросы входа и passkey. PostgreSQL 17 генерирует UUIDv7 через `eh_uuidv7()`.
У passkey отдельно хранится уникальный бинарный ID, полученный от аутентификатора.
У отсчётов в `activity_samples` и `health_samples` составной ключ из UUID
активности или атлета и времени. Обе гипертаблицы разбиты по `sampled_at`.
Отсутствующие измерения хранятся как SQL NULL. Таблица самих активностей
относится к следующей задаче.

### Настройка входа

Все пути ниже начинаются с `/api/v1`. Формы запросов доступны в `/docs`.
Для сессионных JWT сгенерируйте ключ командой `openssl rand -hex 32`
и задайте полученное значение в переменной `SECRET_KEY` окружения API. При отсутствии ключа вход возвращает 503.
Штатный `GET /api/v1/health` доступен без авторизации. Настройка внешнего HTTPS описана в разделе 6.

| Способ | Настройка и обмен |
| --- | --- |
| Email | Настройте `SMTP_HOST`, `SMTP_PORT` (587), `SMTP_FROM` и при необходимости `SMTP_USER`, `SMTP_PASSWORD`. SMTP submission использует STARTTLS с проверкой сертификата. `POST /auth/email/start` принимает email. Письмо доставляет одноразовый код на 15 минут. В базе хранится SHA-256 кода. Повторный запрос к тому же адресу в этом окне возвращает 202. Получатель передаёт код и выбранный пароль в `/auth/email/confirm`. `/auth/email/login` принимает email и пароль. Хеш пароля — Argon2id с отдельной солью. |
| Passkey | Задайте `WEBAUTHN_RP_ID` (DNS-имя сайта) и точный `WEBAUTHN_ORIGIN` со схемой и портом. Локальные значения по умолчанию — `localhost` и `http://localhost:8080`. С действующей сессией вызовите `POST /auth/passkeys/register/start`, передайте `options` в WebAuthn браузера, верните JSON credential и `request_id` в `/register/finish` под тем же аккаунтом. Для входа вызовите `/auth/passkeys/login/start` и `/auth/passkeys/login/finish`. Требуются discoverable credential и проверка пользователя аутентификатором. |
| Telegram | Настройте адреса в BotFather → Login Widget по инструкции ниже, оставьте RS256 и задайте `TELEGRAM_CLIENT_ID`. `POST /auth/telegram/start` возвращает ID запроса, client ID и nonce для официальной Telegram Login JS. Передайте `request_id` и полученный `id_token` в `/auth/telegram/finish`. API получает JWKS по фиксированному HTTPS-адресу Telegram, проверяет подпись, issuer, audience, iat, exp и nonce. Аккаунт определяется по проверенному `sub`. Пустой client ID выключает адаптер. [Документация Telegram Login](https://core.telegram.org/bots/telegram-login) |

**Вход через Telegram с нескольких доменов.** Откройте в BotFather бота, чей Client ID указан в `TELEGRAM_CLIENT_ID`, и выберите **Login Widget**.
Проверьте оба списка для каждого сайта, сохранив уже работающие адреса.

- В **Trusted Origins** добавьте точный адрес сайта со схемой и портом, если он нестандартный, например `https://sport.example.org`. Это позволяет открыть окно Telegram Login JS и на внутренних страницах.
- В **Redirect URIs** укажите точные адреса возврата, которые использует приложение. Для корня сайта это `https://sport.example.org/`. Если используется отдельный OIDC callback, укажите его полный путь.

Проверьте вход с главной и с внутренней страницы каждого домена. Если Telegram показывает `redirect_uri required`, хотя параметр есть в запросе, сверьте домен с **Trusted Origins**. Одного адреса корня в **Redirect URIs** может быть недостаточно. См. [инструкцию Telegram](https://core.telegram.org/bots/telegram-login#registering-your-allowed-urls).

WebAuthn и Telegram используют одноразовые запросы сроком пять минут. При
успешной проверке транзакция удаляет запрос и сохраняет результат. Библиотека
WebAuthn проверяет challenge, origin и RP ID, при входе проверяет подпись и счётчик.
Сервер сверяет user handle с владельцем сохранённого credential. Сессионный JWT
действует 30 минут. Передавайте его в `Authorization: Bearer <token>`.

### Разрешения тренеров

Атлет вызывает `PUT /athletes/{athlete_id}/coaches/{coach_id}` и передаёт
роль (`head`, `swimming`, `running`, `cycling`, `strength` или `assistant`) и явное разрешение `can_read_health`.
Повторный PUT обновляет эту пару. DELETE по тому же адресу отзывает доступ.
`GET /athletes/{athlete_id}/diary/health` возвращает до 100 последних отсчётов.
Каждый запрос тренера проверяет текущую связь в PostgreSQL и удерживает
блокировку чтения до завершения транзакции. После завершённого отзыва прежний
JWT получает 403. Сессии остальных тренеров используют их собственные связи.
Ответы дневника и входа помечаются `Cache-Control: no-store`.

### Воспроизводимая проверка

`./scripts/verify.sh` включает интеграционные тесты. Нужны Docker и образ
`timescale/timescaledb:latest-pg17`. Для отдельного прогона базы и API:

```bash
uv run --no-sync pytest -sv apps/api/tests/test_foundation_schema.py apps/api/tests/test_auth_and_coach_acl.py apps/api/tests/test_passkeys.py apps/api/tests/test_telegram.py apps/api/tests/test_migration_0002.py apps/api/tests/test_dedup_and_multisport.py
```

Фикстура создаёт временный контейнер с уникальным именем, тестовой БД и
случайным портом на 127.0.0.1. На нём выполняются upgrade, downgrade и повторный
upgrade. После тестов фикстура удаляет контейнер с его томом. Доставку письма
принимает тестовый почтовый ящик, тестовый сервер отдаёт JWKS, программный
аутентификатор подписывает данные ключом ES256. Тестовые ключи создаются при прогоне.

Лицензии новых Python-зависимостей сверены по метаданным пакетов и текстам
лицензий. Alembic, SQLAlchemy, PyJWT, argon2-cffi и bindings, Mako, cbor2 — MIT.
WebAuthn, MarkupSafe, pycparser — BSD-3-Clause. pyasn1 и pyasn1-modules —
BSD-2-Clause. psycopg и psycopg-binary — LGPL-3.0-only. email-validator —
Unlicense, dnspython — ISC, cffi — MIT-0, pyOpenSSL и tzdata — Apache-2.0,
cryptography — Apache-2.0 OR BSD-3-Clause.

## 9. Приём активностей, дедупликация, мультиспорт и очередь

Миграция `0002` добавляет таблицы активностей и
очереди и колонки `lat`/`lon` в существующую гипертаблицу `activity_samples`.
Миграция `0001` не изменяется. `0002` проверена на PostgreSQL 17 с TimescaleDB:
upgrade с `0001` сохраняет аккаунты, downgrade возвращает схему `0001`, повторный
upgrade снова зелёный. Базовые гипертаблицы и их ключи остаются прежними.

### Схема

| Таблица | Назначение и гарантии |
| --- | --- |
| `raw_artifacts` | Оригинал файла: `owner_id`, `sha256 bytea`, размер, `media_type`, `storage_backend`, `storage_key`. Уникален `(owner_id, sha256)`. Триггер `raw_artifacts_immutable` запрещает UPDATE строки. |
| `activities` | Спортивная запись владельца. `merged_into_id` отмечает дубль, склеенный с канонической записью; `merge_suppressed` хранит решение пользователя после unmerge; `relative_stream` — исходные 1 Гц отсчёты файла с относительными часами; `auto_share_blocked` — запрет автопубликации. |
| `activity_segment_laps` | Этапы мультиспорта (`Swim`, `T1`, `Bike`, `T2`, `Run`) общего родителя, порядок в `position`. Отдельных дочерних `Activity` нет, поэтому недельный объём не может сложить гонку и этапы дважды. |
| `activity_source_links` | Происхождение: `file` (FIT/GPX/TCX), `intervals_icu`, `strava_api`; внешний id, атрибуция, флаг `private`. Уникальны `artifact_id` и `(owner_id, source, external_id)`. |
| `ingestion_jobs` | Очередь: `kind`, `dedupe_key` (уникальный), `status`, `attempts`, `available_at`, `locked_at`, `locked_by`, `last_error`, `result_activity_id`. |

Внешние ключи связывают активности, этапы, оригиналы и результаты задач только
в пределах одного владельца. Удаление родителя обнуляет ссылку на него и
сохраняет владельца оставшейся записи.

Все связи активностей и этапов идут через составной внешний ключ
`(activity_id, owner_id)` в `activities(id, owner_id)`: запись одного атлета
нельзя привязать к чужой активности. Каждый запрос API фильтрует по `owner_id`
из JWT; чужая запись отвечает `404`.

### Маршруты

Все пути ниже требуют `Authorization: Bearer <JWT>` и находятся под `/api/v1`.
Ответы помечаются `Cache-Control: no-store`. GPS-отсчёты и оригинальные байты
через эти (и любые публичные) маршруты не отдаются.

| Метод и путь | Поведение |
| --- | --- |
| `POST /activities/upload` | Принимает multipart `file` с расширением `.fit`, `.gpx` или `.tcx`. Архивирует оригинал, проверяет его через `endurance_core` и ставит задачу в очередь. Первая загрузка — `201` с активностью, повтор того же файла — `200` с той же активностью. Недекодируемый файл — `422`, слишком большой — `413`. |
| `GET /activities` | Список записей владельца без склеенных дублей, `limit` 1–200. |
| `GET /activities/{id}` | Запись с этапами, источниками, `merged_activity_ids`, `auto_share_blocked` и `auto_share_reason` (`strava_api` или `private_source`). |
| `POST /activities/{id}/unmerge` | Отменяет склейку: дубли становятся самостоятельными записями со своими источниками и отсчётами. Повторный автоматический merge для этих записей запрещён. `409`, если склеивать нечего или запись сама является дублем. |
| `GET /activities/summary/weekly?start=YYYY-MM-DD&end=YYYY-MM-DD` | Недельный объём по ISO-неделям UTC: количество, время, дистанция и разбивка по спорту. Учитываются только `merged_into_id IS NULL`; этапы входят в гонку. Записи без абсолютного старта сюда не попадают. |
| `POST /integrations/intervals/import` | Импорт активностей из Intervals.icu по сохранённому ключу и ID атлета; необязательный ключ в теле используется разово, не логируется и не возвращается. |

### Правила приёма

- Оригинал фиксируется до любой обработки: приём сначала архивирует байты и
  только затем декодирует их. zstd (`ZstdCompressor`, level 10) и SHA-256.
  Локальный том пишет кадр во временный файл, `fsync` и атомарный `link` под
  финальным именем, поэтому конкурентный писатель видит либо готовый кадр, либо
  ничего, но не половину; проигравший гонку читает и проверяет готовый файл.
  S3-хранилище адресует объекты тем же SHA-256, отправляет `ChecksumSHA256`,
  создаёт объект условным `If-None-Match: *` и на `412` читает существующий.
  Повреждение — `ArtifactIntegrityError`, не пустая запись. Отклонённый
  недекодируемый файл остаётся в архиве как зафиксированный оригинал.
- Автоматическая склейка допустима только для одного владельца, одного
  нормализованного вида спорта (`swim`, `bike`, `run`), при абсолютном старте у
  обеих записей в окне ±180 секунд и разнице длительности не более ±5%.
  Мультиспорт, записи без старта и записи после ручного unmerge не склеиваются.
- Приём сериализуется advisory-блокировкой владельца, поэтому два воркера не
  могут одновременно не найти совпадение и создать два дубля. `POST
  /activities/{id}/unmerge` берёт ту же блокировку: импорт не может приклеить
  новый дубль между выборкой кандидата и разъединением, а после разъединения
  `merge_suppressed` запрещает автоматическую склейку.
- Относительные часы FIT (нет абсолютного старта) сохраняются в
  `activities.relative_stream` вместе с отсчётами без времени. Такая запись
  получает `start_at = NULL`, не участвует в сопоставлении по времени и не
  попадает в недельную статистику; выдуманной даты 1970 года не возникает.
- `strava_api` всегда `private`. Флаг `auto_share_blocked` канонической записи
  пересчитывается по всей группе склейки, поэтому публичный файл, склеенный со
  Strava-записью, тоже запрещён к автопубликации; после unmerge каждая запись
  считает флаг по своим источникам.

### Хранилище и настройки

| Переменная | Значение по умолчанию | Смысл |
| --- | --- | --- |
| `STORAGE_BACKEND` | `local` | `local` или `s3`. |
| `STORAGE_LOCAL_PATH` | `./data/artifacts` (`/data/activities` в Compose) | Корень локального тома. |
| `S3_ENDPOINT` | пусто | MinIO/совместимый endpoint; пусто — AWS. |
| `S3_BUCKET`, `S3_PREFIX`, `S3_REGION` | пусто, `raw`, `us-east-1` | Куда и под каким префиксом класть zstd-объекты. |
| `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | пусто | Ключи доступа для `s3`. При пустых значениях boto3 использует штатную цепочку учётных данных. |
| `MAX_UPLOAD_MB` | `32` | Предел размера загружаемого файла. |

Запуск приложения с S3 проверяется со штатным SDK. Условная запись архива
проверяется с имитацией S3-клиента.

### Очередь и воркер

Очередь работает на PostgreSQL и не требует Redis. Задача забирается одним
оператором `UPDATE ... FROM (SELECT ... FOR UPDATE SKIP LOCKED)`, поэтому
одновременные воркеры получают разные задачи. Аренда — 300 секунд: задача
упавшего воркера снова доступна после истечения аренды. Ошибка обработки
фиксируется в `last_error`, задача возвращается в `pending` с задержкой
`min(attempts, 60) * 10` секунд, после `max_attempts` становится `failed`.
Обработка идёт в SAVEPOINT, поэтому откат одной задачи не ломает транзакцию
фиксации ошибки. Переходы `done`/`pending` проверяют `status = 'running'`,
`locked_by` и `attempts` захвата: воркер с истёкшей арендой не может переписать
задачу, которую уже завершил новый владелец. API и воркер сначала блокируют
строку задачи, затем берут блокировку владельца. Повторная загрузка может
сразу захватить ожидающую или исчерпавшую попытки задачу. Воркер учитывает
`available_at` для фоновых повторов. Успех фиксируется в `done` с
`result_activity_id` в той же транзакции, что и активность.
Повторная обработка идемпотентна: связь `artifact_id` уникальна, и уже созданная
активность возвращается без дублей.

При новой загрузке `POST /activities/upload` передаёт результат разбора
первой попытке в памяти. Проверка SHA-256 архива сохраняется. При ошибке
формата API сохраняет оригинал и возвращает `422` без постановки задачи.
При временном сбое обработки API возвращает `503`. Фоновая попытка заново
читает и разбирает оригинал из архива.

В штатном Compose сервис `api` задаёт `INGESTION_WORKER=true`. После миграций
Uvicorn запускает приложение, которое на время своей работы создаёт один
поток обработки очереди на процесс API. Поток использует общий пул подключений
и хранилище API, при пустой очереди ждёт две секунды. При остановке API
прерывает ожидание и дожидается завершения текущей транзакции до закрытия пула.

Вне Compose для встроенного обработчика задайте `INGESTION_WORKER=true`.
По умолчанию вне Compose он выключен. Отдельный процесс с теми же
`DATABASE_URL` и настройками хранилища можно запустить вручную.

```bash
# Один проход
PYTHONPATH=apps/api uv run --no-sync python -m endurance_api.worker --once

# Непрерывная обработка до SIGTERM/SIGINT
PYTHONPATH=apps/api uv run --no-sync python -m endurance_api.worker
```

### Мост Intervals.icu

`POST /integrations/intervals/import` принимает `oldest`, `newest` и
необязательные `athlete_id` и `api_key`. Без явного ключа и ID используются
сохранённые в `intervals_configs` значения (миграция `0035`): OAuth bearer-токен
или API-ключ; при их отсутствии возвращается `422`. OAuth-подключение идёт по
authorization-code flow: `POST /integrations/intervals/oauth/start` выдаёт URL
Intervals.icu с подписанным `state` на 15 минут, публичный callback
`GET /integrations/intervals/oauth/callback` обменивает код на токен на сервере
(`INTERVALS_CLIENT_ID`, `INTERVALS_CLIENT_SECRET`, scope
`ACTIVITY:WRITE,WELLNESS:READ,CALENDAR:WRITE,SETTINGS:READ`) и сохраняет его в
шифротексте. На запросы к API идёт `Authorization: Bearer`, а при отключении
токен отзывается через `DELETE /api/v1/disconnect-app`. Без OAuth-переменных
карточка предлагает сохранить API-ключ. Запрос идёт на фиксированный
`https://intervals.icu/api/v1/athlete/{id}/activities` с HTTP Basic
(`API_KEY:<ключ>`), без редиректов и с таймаутом 15 секунд. Ответ разбирается
только как список объектов. Для каждой записи сохраняются внешний `id`,
провайдер, атрибуция `Intervals.icu · <источник> · athlete <id>` и длительность
(`elapsed_time`, иначе `moving_time`). Записи без `id`, `start_date` или
длительности пропускаются как ограниченные заглушки, а не превращаются в нули.
Источник `STRAVA` импортируется как `strava_api` и остаётся приватным.
Повторный импорт по тому же внешнему id возвращает существующую активность.

Тесты с `httpx.MockTransport` проверяют хост, путь, параметры и Basic-заголовок.
При ошибке валидации API возвращает общий ответ 422 без входных значений.

### Проверка

```bash
uv run --no-sync pytest -sv apps/api/tests/test_dedup_and_multisport.py apps/api/tests/test_migration_0002.py
cargo test -p endurance-core --test fit_activity_fixtures
./scripts/verify.sh
```

Тест `crates/endurance-core/tests/fit_activity_fixtures.rs` сверяет FIT-фикстуры
`apps/api/tests/fixtures/*.fit` с байтами кодера `rustyfit` и проверяет результат
декодирования. Rust включает байты фикстур при сборке тестов.

Новые зависимости: `zstandard` — BSD-3-Clause, `python-multipart` — Apache-2.0,
`httpx` переведён в зависимости среды исполнения (BSD-3-Clause).
`boto3` (Apache-2.0) входит в штатную установку и загружается при выборе
`STORAGE_BACKEND=s3`.

## 10. Агрегатор устройств и «Окно состояния без шума»

Миграция `0003` добавляет три таблицы и не меняет
`0001`/`0002`. Она проверена на PostgreSQL 17 с TimescaleDB: upgrade
`0002 → 0003` сохраняет существующие данные, downgrade `0003 → 0002` удаляет только
новые таблицы, повторный upgrade снова зелёный. Все внешние ключи владельца —
`owner_id → users(id) ON DELETE CASCADE`; составной `(id, owner_id)` оставлен
для будущих связей по образцу миграции `0002`. UUID строк — `eh_uuidv7()`.

### Схема

| Таблица | Назначение и гарантии |
| --- | --- |
| `device_source_priorities` | Порядок источников владельца: `provider`, `position` (0 — первый). Уникальны `(owner_id, provider)` и `(owner_id, position)`. |
| `daily_wellness_logs` | Одна дневная метрика от одного провайдера: `local_date`, `metric`, `provider`, `value`, `unit`, `origin`, `source_app`, `device`, `device_id`, `recorded_at`, `zone_offset`. Уникально `(owner_id, local_date, metric, provider)`, поэтому сон, восстановление, шаги и стресс одного дня не затирают друг друга. |
| `subjective_checkins` | Короткий утренний чек-ин: `local_date`, `fatigue` 1–5, `sleep_quality` 1–5 (может быть NULL), `note` до 280 символов. Уникально `(owner_id, local_date)`: повторный PUT обновляет одну строку. |

Ограничения БД: `value >= 0`; дневной стресс `0–100`; сон, HRV и RHR строго
`> 0`; длительность сна и каждая фаза (`awake`/`light`/`deep`/`rem`) не больше
`1440` минут, а измеренный `0` фазы допустим; единица жёстко привязана к метрике
(`minutes`, `ms`, `bpm`, `count`, `score`). Поэтому настоящий `0` шагов,
допустимый `0` дневного стресса и измеренный `0` фазы сохраняются, а нулевой
HRV/RHR не превращается в измерение. Пропуск — отсутствие строки, а не ноль.

### Контракт Open Wearables

Адаптер `apps/api/endurance_api/integrations/open_wearables_adapter.py` сверен с
официальным upstream `the-momentum/open-wearables` на коммите
[`99ee4e25572983a84455b962a33abf04d000b4fb`](https://github.com/the-momentum/open-wearables/tree/99ee4e25572983a84455b962a33abf04d000b4fb):

- [`docs/dev-guides/integration-guide.mdx`](https://github.com/the-momentum/open-wearables/blob/99ee4e25572983a84455b962a33abf04d000b4fb/docs/dev-guides/integration-guide.mdx) — конверт `{data, pagination, metadata}` и семантика `source.provider`/`source.device`.
- [`backend/app/schemas/responses/activity/summaries.py`](https://github.com/the-momentum/open-wearables/blob/99ee4e25572983a84455b962a33abf04d000b4fb/backend/app/schemas/responses/activity/summaries.py) — `SleepSummary` (`date`, `source`, `duration_minutes`, `stages`, `avg_hrv_rmssd_ms`, `avg_hrv_sdnn_ms`) и `RecoverySummary` (`resting_heart_rate_bpm`, отдельные RMSSD/SDNN).
- [`backend/app/schemas/utils/metadata.py`](https://github.com/the-momentum/open-wearables/blob/99ee4e25572983a84455b962a33abf04d000b4fb/backend/app/schemas/utils/metadata.py) — `SourceMetadata` (`provider`, `source`, `device`, `device_type`, `device_id`).
- [`backend/app/schemas/model_crud/activities/health_score.py`](https://github.com/the-momentum/open-wearables/blob/99ee4e25572983a84455b962a33abf04d000b4fb/backend/app/schemas/model_crud/activities/health_score.py) — `category`, `value`, `recorded_at`, `zone_offset`.
- [`backend/app/constants/health_scores.py`](https://github.com/the-momentum/open-wearables/blob/99ee4e25572983a84455b962a33abf04d000b4fb/backend/app/constants/health_scores.py) — дневной стресс Garmin `0–100`; readiness не подменяет стресс.
- [`backend/app/schemas/enums/series_types.py`](https://github.com/the-momentum/open-wearables/blob/99ee4e25572983a84455b962a33abf04d000b4fb/backend/app/schemas/enums/series_types.py) — `steps` в `count`, `garmin_stress_level` в `score` (1–100), `resting_heart_rate` в `bpm`.
- [`summaries_service.py`](https://github.com/the-momentum/open-wearables/blob/99ee4e25572983a84455b962a33abf04d000b4fb/backend/app/services/summaries_service.py#L103) описывает заполнение отдельных показателей сводки восстановления из других источников. [`TimeSeriesSample`](https://github.com/the-momentum/open-wearables/blob/99ee4e25572983a84455b962a33abf04d000b4fb/backend/app/schemas/responses/activity/data_point_responses.py) хранит источник и конец периода.

Принимается полезное подмножество; неизвестные поля игнорируются. Каждая секция
— массив или конверт `{"data": [...]}`:

| Секция | Поля |
| --- | --- |
| `sleep` | `date`, `source{provider, source, device, device_type, device_id}`, `duration_minutes`, `stages{awake,light,deep,rem}_minutes`, `avg_hrv_rmssd_ms`, `avg_hrv_sdnn_ms`. |
| `recovery` | `date`, `source{...}`, `sleep_duration_seconds`, `resting_heart_rate_bpm`, `avg_hrv_rmssd_ms`, `avg_hrv_sdnn_ms`. В добавленном поле `metric_sources` ключ — имя входного показателя, значение — его подтверждённый `SourceMetadata`. |
| `health_scores` | `category` (берётся только `stress`), `value`, `recorded_at`, `zone_offset`, `provider`, `source{...}`. |
| `timeseries` | Исходный `TimeSeriesSample` с `timestamp`, `type` (`steps`, `garmin_stress_level` или `resting_heart_rate`), `value`, `unit`, `is_daily_total`, `zone_offset` и вложенным `source{provider, source, device, device_type, device_id}`. Для пульса покоя также нужны `period_end` и вложенный источник. Для шагов и стресса поддерживаются плоские поля локальной выгрузки. |

Правила приведения:

- `SleepSummary.duration_minutes` и ночной HRV приходят в минутах и `ms`.
  У `RecoverySummary` общий `source` описывает сводку. Адаптер берёт источник
  каждого показателя из `metric_sources` и пропускает показатели без него.
  Подтверждённые значения сна и HRV из сводки заполняют пропуски.
  Фазы `stages{awake,light,deep,rem}_minutes` сохраняются отдельными метриками
  `sleep_awake_minutes`/`sleep_light_minutes`/`sleep_deep_minutes`/
  `sleep_rem_minutes` с источником и единицей `minutes`; нулевая фаза — реальное
  измерение, отсутствующая — `null`.
- Пульс покоя можно импортировать непосредственно из `timeseries` с
  `resolution=1day`, `type=resting_heart_rate`, `unit=bpm` и явным источником.
  Начало периода совпадает с местной полуночью, длительность 23–25 часов
  учитывает перевод часов. Сырые, многодневные и обезличенные точки пропускаются.
- Дневной стресс берётся из `health_scores` с `category = "stress"`, провайдер
  `garmin` и значением `0–100`; стресс другого провайдера пропускается, потому
  что upstream документирует эту шкалу только для Garmin. `garmin_stress_level`
  из `timeseries` принимается только от `garmin`, только как дневной итог
  (`is_daily_total = true`), в единицах `score`; значения вне `1–100` (включая
  сентинелы Garmin `0`/`-1`) пропускаются как «нет измерения».
- Шаги берутся только из `timeseries` `type = steps`, `unit = count`,
  `is_daily_total = true`. `ActivitySummary` для шагов намеренно не используется:
  upstream может подставить шаги другого провайдера, чем `source`, и точная
  атрибуция без метаданных была бы ложной.
- Календарная дата `sleep`/`recovery` — поле `date`. Для `health_scores` и
  `timeseries` дата вычисляется как `recorded_at` в явном `zone_offset`; если
  отдельного смещения нет, используется собственный offset aware-timestamp
  (например, `2026-12-04T00:30:00+03:00` — это 4 декабря), а наивное время
  читается как UTC. Внешние `user_id`/`owner_id` игнорируются: владелец всегда
  из JWT.
- Повторный импорт идемпотентен по `(owner, local_date, metric, provider)`.
  Пачка захватывает транзакционную advisory-блокировку атлета до записи. Так
  пачки одного владельца обрабатываются последовательно при любом порядке
  строк. Запись использует `INSERT ... ON CONFLICT DO NOTHING`, а
  `recorded_at` нормализуется в UTC до сравнения. Импорт обрабатывает локальный JSON.

### Маршруты

Все пути требуют `Authorization: Bearer <JWT>` и находятся под `/api/v1`.
Ответы и ошибки, включая непредвиденный `500` приватного маршрута, помечаются
`Cache-Control: no-store`. В `422` не возвращается сырой ввод: для окна —
`{"detail": "Invalid state window input"}`, для импорта —
`{"detail": "Invalid integration input"}`.

| Метод и путь | Поведение |
| --- | --- |
| `GET /state-window?date=YYYY-MM-DD&zone_offset=+03:00&planned_duration_minutes=60&planned_week_minutes=300` | Компактное окно состояния на локальную дату. `zone_offset` по умолчанию `+00:00`; плановые минуты необязательны. |
| `GET /state-window/priority` | Сохранённый порядок провайдеров (пустой список по умолчанию). |
| `PUT /state-window/priority` | Тело `{"providers": ["oura", "garmin"]}`; до 20 уникальных slug. Полностью заменяет порядок. |
| `GET /state-window/checkin?date=YYYY-MM-DD` | Чек-ин на дату или `404`. |
| `PUT /state-window/checkin` | Тело `{"date", "fatigue" 1–5, "sleep_quality" 1–5|null, "note"|null}`. Повтор обновляет ту же строку. |
| `POST /integrations/open-wearables/import` | Локальный JSON-импорт владельца; возвращает `created/updated/unchanged/skipped`. |

Ответ окна содержит `date`, `zone_offset`, `verdict{code,intensity,reasons,score,signals_used}`,
`metrics` (по каждой из десяти метрик — `value`, `unit`, `provider`, `source_app`,
`device`, `device_id`, `origin`, `recorded_at` или `null`), `baselines`,
`checkin`, `load{day,week}` и `missing`.

### Слияние источников

Порядок: сохранённый `position`, затем провайдеры с данными по алфавиту. Для
каждой метрики берётся первый источник с валидным значением; значения двух
источников никогда не суммируются (в тесте Oura и Garmin дают разные шаги, а
окно показывает шаги выбранного источника, не сумму). Смена приоритета меняет источник, но не
создаёт дублей. Шаги `0` и стресс `0` остаются `0`; отсутствующая метрика —
`null`. Источник, устройство и `device_id` сохраняются в ответе для каждой
метрики.

### Личная норма и вердикт

Личная норма использует до 30 календарных дней перед выбранной датой, начиная
не ранее `0001-01-01`. Z-score требует следующих условий.

- не менее 14 значениях;
- ненулевом выборочном стандартном отклонении;
- совпадают метрика, провайдер, тип записи, идентификатор устройства, модель
  и приложение-источник. При отсутствующем `device_id` известная модель
  и приложение по-прежнему учитываются.

Правила MVP (сумма баллов):

| Сигнал | Баллы |
| --- | --- |
| Сон | `< 330 мин` — 2; `< 390 мин` — 1; ниже `0.85 ×` личной средней — 1. |
| HRV (RMSSD, иначе SDNN) | `z ≤ -1.5` — 2; `z ≤ -1.0` — 1. |
| RHR | `z ≥ 1.5` — 2; `z ≥ 1.0` — 1. |
| Дневной стресс | `≥ 76` — 2; `≥ 51` — 1. |
| Чек-ин | усталость 5 — 3, 4 — 2, 3 — 1; `sleep_quality = 1` — ещё 1. |
| Нагрузка | факт выше плана дня или недели — 1. |

`signals_used` считает только оценённые сигналы: сон (абсолютные пороги),
HRV и RHR — лишь при наличии сравнимой личной нормы, дневной стресс и чек-ин;
шаги и фазы сна сигналом готовности не являются. Одиночный HRV без истории не
даёт ложного `ready` и не увеличивает `signals_used`. Без единого сигнала
вердикт — `insufficient_data` / `unknown` с причиной `no_signals`, ложного
зелёного нет. Иначе: `≥ 4` — `recover`/`rest`, `≥ 2` — `caution`/`reduce`,
иначе `ready`/`as_planned`. Высокий стресс вместе со сниженным HRV даёт
минимум `caution`, то есть понижает интенсивность.
Коды причин: `sleep_below_norm`, `hrv_below_baseline`,
`resting_heart_rate_above_baseline`, `high_daytime_stress`,
`daytime_stress_elevated`, `subjective_fatigue`, `load_above_plan`, `no_signals`.

### План, факт и границы дня

Факт — сумма `duration_sec` канонических активностей: только
`merged_into_id IS NULL`, абсолютный `start_at`, без относительных FIT и без
строк этапов. Поэтому дубли, относительные файлы и этапы триатлона не считаются
дважды. Если за интервал нет ни одной канонической активности, факт —
`actual_seconds = null` и статус `unknown`, а не выдуманный ноль; измеренный
ноль остаётся нулём. План приходит в минутах и переводится в секунды;
сравнение всегда в секундах. День — `[00:00, 24:00)` по фиксированному
`zone_offset`, неделя — ISO-неделя с понедельника по тому же смещению. Смещение
фиксированное; переходы DST в MVP не моделируются; на границе календаря
(`9999-12-31`) верхняя граница интервала остаётся открытой вместо переполнения.
Статус: `< 0.8` — `under`, `> 1.2` — `over`, иначе `on_target`; без плана —
`unknown` и `null` в плановой части. Нулевой план и нулевой факт — `on_target`;
нулевой план при факте — `over`.

### Проверка

```bash
uv run --no-sync pytest -sv apps/api/tests/test_state_window.py apps/api/tests/test_migration_0003.py apps/api/tests/test_migration_0002.py apps/api/tests/test_foundation_schema.py
./scripts/verify.sh
```

`test_state_window.py` — чёрные HTTP-тесты на реальном приложении и БД:
Oura + Garmin в один день и обратный порядок, повторный импорт, настоящие нули,
пропуски, два атлета, отсутствие аутентификации, план/факт по каноническим
активностям, пороги baseline и изоляция источников. `test_migration_0003.py`
проверяет `0002 → 0003 → 0002 → 0003` на PostgreSQL 17/TimescaleDB, UUIDv7,
внешние ключи и ограничения значений.

## 11. Планирование, методики, пороги и `Diff & Undo`

Миграция `0004` не меняет `0001`–`0003`. Она
проверена на PostgreSQL 17 + TimescaleDB циклом `0003 → 0004 → 0003 → 0004`:
downgrade удаляет только новые таблицы и возвращает прежнее ограничение ролей,
повторный upgrade снова зелёный. Все строки получают `eh_uuidv7()`.

### Схема

| Таблица | Назначение и гарантии |
| --- | --- |
| `macro_cycles` | Сезонный план: `goal`, `experience`, три независимые оси (`season_structure`, `intensity_distribution`, `workout_focus`), даты. |
| `meso_blocks` | Блок внутри плана: `position`, `focus` (`base`/`build`/`peak`/`taper`), даты. |
| `planned_workouts` | Запланированная тренировка: дата, спорт, DSL, рассчитанные `duration_sec`/`distance_m`, основные цели (мощность/темп/пульс), статус и причина override. |
| `threshold_versions` | Датированные пороги мощности `ftp_watts`, `running_cp_watts`, `cycling_cp_watts` и пороги для пульса и темпа `threshold_hr_bpm`, `css_mps`, `threshold_pace_sec_km`. Уникально `(owner_id, metric, effective_from)`. |
| `plan_revision_snapshots` | Полное состояние плана перед мутацией: `operation`, `payload jsonb`. Нужен для атомарного undo. |

Изоляция обеспечена в PostgreSQL, а не только в коде: у каждой таблицы есть
`UNIQUE (id, owner_id)`, а дочерние строки ссылаются на родителя составным
внешним ключом `(plan_id, owner_id)` / `(meso_block_id, owner_id)`. Поэтому
блок, тренировку или снимок нельзя привязать к чужому циклу, даже если
приложение ошибётся. Каждый запрос API дополнительно фильтрует по `owner_id`
из JWT; чужая сущность отвечает `404`.

### Методики и Навигатор «Стаж × Цель»

`services/methodology_catalog.py` не читает личные данные и доступен без JWT.
Три оси независимы: структура сезона (`linear`, `block`, `reverse`, `pyramid`),
распределение интенсивности (`polarized_80_20`, `pyramidal`, `sweet_spot`,
`norwegian_threshold`) и фокус тренировок (`endurance`, `speed`,
`strength_power`). Навигатор — матрица `3 × 3` по стажу
(`beginner_lt_1y`, `amateur_1_3y`, `experienced_5y_plus`) и цели. Каждая
рекомендация, предупреждение, карточка науки и коллекция существуют на `ru` и
`en`. Карточки науки содержат `evidence_level` (`high`/`moderate`/`emerging`) и
ссылки на источники; кураторские коллекции перечисляют тренировки и связанные
оси.

Публичные маршруты: `GET /methodology`, `GET /methodology/navigator`,
`GET /methodology/availability`. Они не возвращают персональных данных и
поэтому не помечаются `no-store`.

### Guardrails

`services/guardrails.py` — детерминированные правила без БД:

- Для стажа `beginner_lt_1y` автогенерация Норвежского двойного порога
  (`norwegian_threshold`) и Блоковой периодизации (`block`) блокируется кодами
  `norwegian_threshold_requires_experience` и
  `block_periodization_requires_experience`; доступность также видна в
  каталоге и Навигаторе.
- Рост недельной плановой нагрузки/длительности строго больше `12%` требует
  `override=true` и непустой `override_reason`; иначе коды
  `weekly_load_jump_over_12_percent` или `override_reason_required`. Причина
  сохраняется в `planned_workouts.load_override_reason`.
- `apply-shift` проверяет ту же границу по суммарной недельной нагрузке всех
  планов атлета с учётом порогов на целевой дате: нагрузки, уезжающие в неделю
  с уже запланированными тренировками (или растущие из-за смены CSS/порога), не
  могут превысить базу предыдущей недели до сдвига больше чем на `12%` без
  override.
- Нет базы для сравнения (предыдущая неделя пуста) — нет ложного скачка.

Нарушение отвечает `409` с локализованными кодами; схема запроса проверяется
отдельно и отвечает обезличенным `422`.

### DSL и экспорт

`services/workout_dsl.py` разбирает строки вида `- 15m Z2`,
`5x (4m 105% CP / 2m 55% FTP)`, `8x (100m CSS-2s / 20s rest)`,
`- 30m Pace 4:30/km + HR 150`, `4x (100m Pace 1:45/100m / 20s rest)` и вложенные повторы. Зоны и проценты привязываются
к порогам, действующим на дату тренировки; отсутствующий порог оставляет цель
`null`, а не ноль. Явный диапазон мощности (`150-170W`, в том числе с `–`, `—` или `ВТ`) сохраняется как есть в `power_range_watts`, уходит в Garmin и FIT точными границами, а для ZWO/ERG/MRC используется середина диапазона. `duration_sec` и `distance_m` суммируются по шагам и повторам;
если длительность шага нельзя вывести, итог остаётся `null`. Дистанционный шаг
`100m CSS` берёт темп из `css_mps` (`100 / CSS`), `CSS+2s` — тот же темп плюс
смещение; нулевой темп отклоняется как `422`, а не делением на ноль.

Экспорт использует только `endurance_core`: `.fit` через `encode_fit_workout`,
`.zwo`/`.erg`/`.mrc` через `export_zwo`/`export_erg`/`export_mrc` (повторы
разворачиваются с сохранением чередования шагов), `.ics` через `export_ics`.
В `.fit` целевая мощность передаётся как штатным полем `Target::POWER`, так и
вместе с темпом, пульсом и CSS-смещением в `notes` шага, чтобы ни один канал
не терялся молча; имя файла кодируется по RFC 5987 (`filename*=UTF-8''…`),
поэтому кириллица не ломает `Content-Disposition`. Для `.erg` каждый рабочий шаг требует мощности в ваттах.
Для целей в % CP расчёт берёт беговой или велосипедный CP по виду спорта.
В `.zwo` и `.mrc` для этих шагов дополнительно нужен FTP, чтобы представить
ватты в долях FTP. Для `.ics` нужна известная длительность.

### Матрица часов

`services/device_compatibility.py` проверяет тренировку до экспорта для
`garmin`, `wahoo`, `coros`, `suunto`, `apple_watch`. Wahoo при двойной цели шага
(`Pace + HR` или `Power + HR`) получает явное предупреждение `wahoo_dual_target`;
вложенные повторы и плавание с отдыхом на Wahoo — ошибки. Предупреждение требует
`acknowledge_warnings=true` перед экспортом; ошибка блокирует экспорт. Ответ
`409` содержит локализованный код, шаг и `requires_acknowledgement`.

### Версионирование порогов

Смена FTP/CP/ПАНО/CSS создаёт новую строку `threshold_versions` с
`effective_from`. Прошлые выполненные и запланированные тренировки до этой даты
не меняются. При `recalculate_future=true` цели и итоги пересчитываются только у
тренировок со статусом `planned` и датой `>= effective_from`; завершённые
(`completed`) не переписываются даже в будущем. При `false` не меняется ничего,
новая версия начнёт действовать на последующих расчётах.

`apply-shift` и `undo` пересчитывают цели каждой затронутой `planned`-тренировки
по порогам, действующим на её новую/восстановленную дату. Поэтому перенос через
`effective_from` подхватывает будущую версию, а undo не возвращает устаревшую
цель, если после снимка появился новый порог.

### Сдвиг и undo

Все мутации плана, порогов, `apply-shift` и `undo` сначала берут
`pg_advisory_xact_lock(hashtextextended('planning:<owner_id>', 0))` и только
потом блокируют строки, поэтому конкурентные изменения одного атлета
сериализуются без `40P01`.

- `POST /plans/{id}/preview-shift` возвращает структурированный diff и ничего не
  пишет; в diff попадают только `planned`-тренировки.
- `POST /plans/{id}/apply-shift` проверяет Guardrails, сохраняет полный снимок
  планируемых тренировок в `plan_revision_snapshots` и сдвигает даты в одной
  транзакции; `completed` не двигаются.
- `POST /plans/{id}/undo` поднимает последний снимок и восстанавливает строки по
  `id` в одной транзакции: тренировки, созданные после снимка, остаются,
  `completed` не переписываются, цели пересчитываются на восстановленную дату;
  затем снимок удаляется. Повторный undo без снимка — `404`.

### Маршруты

Все маршруты ниже требуют `Authorization: Bearer <JWT>`, находятся под
`/api/v1` и помечаются `Cache-Control: no-store`. Ошибка схемы — `422` с
`{"detail": "Invalid planning input"}` без эха входных значений.

| Метод и путь | Поведение |
| --- | --- |
| `POST /plans` | Создать цикл; запрещённые Guardrails — `409`. |
| `GET /plans`, `GET /plans/{id}` | Список и карточка только владельца; чужая — `404`. |
| `POST /plans/{id}/workouts` | Разобрать DSL, проверить скачок недели, сохранить тренировку. |
| `GET /plans/{id}/workouts` | Тренировки плана по датам. |
| `POST /plans/{id}/preview-shift` | Diff без записи. |
| `POST /plans/{id}/apply-shift` | Guardrails, снимок и сдвиг `planned`-тренировок; `override` + причина при скачке `>12%`. |
| `POST /plans/{id}/undo` | Восстановить последний снимок. |
| `POST /thresholds`, `GET /thresholds` | Новая версия порога и история; пересчёт будущего. |
| `POST /workouts/preview-device` | Разбор DSL и матрица совместимости до экспорта. |
| `POST /plans/{id}/workouts/{workout_id}/export?format=…` | `.fit`/`.zwo`/`.erg`/`.mrc`/`.ics` через Rust-ядро. |

### Со-тренеры и «Окно состояния»

Ограничение ролей `coach_athlete_links` расширено до `head`, `swimming`,
`running`, `cycling`, `strength`, `assistant`; `CoachGrant` принимает те же
значения. Downgrade `0004` удаляет только роли, которых не было в `0001`, и
возвращает прежнее ограничение.

`build_state_window` при пустых `planned_duration_minutes` и
`planned_week_minutes` суммирует активные (`status = 'planned'`) плановые
тренировки владельца за локальный день и ISO-неделю. Если плановых строк нет,
плановая часть остаётся `null`, а не превращается в ноль; явный query-параметр
по-прежнему имеет приоритет. Факт считается только по каноническим активностям.

### Проверка

```bash
uv run --no-sync pytest -sv apps/api/tests/test_planning_guardrails.py \
  apps/api/tests/test_migration_0004.py apps/api/tests/test_state_window.py
./scripts/verify.sh
```

`test_planning_guardrails.py` — чёрные HTTP-тесты на реальном приложении и
PostgreSQL/TimescaleDB: три оси и Навигатор на `ru`/`en`, запреты новичку,
`>12%` с override, смена FTP не трогает прошлое и обновляет будущее,
preview/apply/undo, Wahoo `Pace + HR`, автоподстановка плана в окно состояния,
расширенные роли и изоляция `401`/`404`/`no-store`.
`test_migration_0004.py` проверяет обратимый цикл, `eh_uuidv7()`, составные
внешние ключи и ограничения ролей.

## 12. Соцсеть, клубы, челленджи, ачивки и витрина тренера

Миграция `0005` не меняет `0001`–`0004` и
проверена на PostgreSQL 17 + TimescaleDB циклом `0004 → 0005 → 0004 → 0005`.
Upgrade добавляет `activities.moving_time_sec` (nullable, `>= 0`), десять новых
таблиц и индексы ленты; downgrade удаляет их и колонку, сохраняя все строки
`activities`, `users` и таблиц планирования. Все новые строки получают `eh_uuidv7()`.

### Личный дневник ≠ публичная карточка

`public_activity_cards` хранит только `activity_id`, `caption` и
`clipped_track jsonb`; полей сна, HRV, пульса покоя, дневного стресса,
утреннего чек-ина и приватного опроса в схеме нет. Публикация
`POST /social/activities/{id}/publish`:

1. находит активность только у владельца (чужая — `404`);
2. отклоняет `auto_share_blocked = true` кодом `409` с причиной
   (`strava_api` или `private_source`), включая приватный импорт Intervals.icu;
3. запрещает вторую карточку той же активности (`409`);
4. собирает точки из `activity_samples` или `relative_stream` и **до записи**
   прогоняет их через `endurance_core.clip_track_points(points, zones)`;
5. сохраняет только обрезанную геометрию; в ответе нет ни исходных координат
   внутри домашних дисков, ни полей дневника.

`privacy_zones` — CRUD владельца (`lat`, `lon`, `radius_m > 0`): создание,
чтение, `PUT` и удаление. Зона применяется ко всем публикациям атлета;
удаление зоны не переписывает уже опубликованные карточки.

`GET /social/cards` отдаёт владельцу его карточки и карточки, опубликованные
в клуб, где он состоит. Карточка, чья активность стала
`auto_share_blocked = true` после публикации (например, при склейке со
Strava), исчезает из ленты сразу, без отдельного отзыва.

### Клубы и четыре режима челленджей

`clubs` хранит IANA `timezone`; `club_memberships` связывает клуб и атлета
(создатель становится `owner`). `challenges` принадлежит клубу и владельцу,
`slug` глобально уникален для витрины `/c/{slug}`.

`services/challenges.py` считает только канонические активности
(`merged_into_id IS NULL`), поэтому дубль файла и этапы триатлона не
удваивают результат:

| Режим | Единица | Правило |
| --- | --- | --- |
| `moving_time` | секунды | сумма `moving_time_sec` (у импорта Intervals.icu — `moving_time`), иначе elapsed `duration_sec`; 1 ч бега = 1 ч вело = 1 ч плавания. |
| `normalized_load` | очки | `часы в движении × 60 × коэффициент вида` (бег 1.15, вело 1.0, плавание 0.85, силовая 0.7). |
| `plan_adherence` | % | доля плановых тренировок в окне, для которых есть каноническая активность **того же вида** в тот же **локальный день часового пояса клуба**; одна активность закрывает не более одной плановой тренировки, UTC сервера не используется. |
| `mono_sport_distance` | метры | дистанция одного `sport_filter`; при `indoor_allowed = false` активности без единой GPS-точки (велостанок, дорожка) исключаются. |
| `active_days` | дни | один балл за локальную дату с хотя бы одной подходящей канонической активностью; часы и число тренировок в день не важны. Это отдельный минимальный режим: `workouts` по-прежнему считает записи. |

`require_device_file = true` оставляет в зачёте только активности, у чьей
группы склейки (канонической записи или её склеенного дубля) есть
`ActivitySourceLink(source = 'file')` с архивным оригиналом
(`artifact_id IS NOT NULL`): ручные записи, одиночные провайдерские импорты и
ссылки без сохранённого файла не участвуют. Время в движении (`moving_time_sec`)
и наличие GPS-точек при `indoor_allowed = false` также определяются по всей
группе склейки независимо от порядка импорта.

Призовые челленджи (`reward_type`, `reward_code_template`, `draw_date`)
разблокируют финишёру персональный промокод (`{athlete}`, `{slug}`,
`{challenge}`) или `unlocked_certificate_id` только при достижении
`target_value` и `sponsor_consent = true`. `{athlete}` подставляется из
SHA-256 пары `(challenge_id, athlete_id)`, а не из общего префикса UUIDv7,
поэтому коды разных финишёров не совпадают. Согласие на розыгрыш не влияет на
сам прогресс. Публичная `GET /c/{slug}` отдаёт описание, цель, число
участников, таймер до `draw_date` и таблицу лидеров из обезличенных алиасов
(`athlete-xxxxxxxx`) без email, промокодов и сертификатов.

Для `active_days` доступны ступени (`challenge_levels`, например 3/5/7 дней) и цифровые награды (`challenge_awards`, уникальность по `challenge_id`, `athlete_id`, `days`): повторный пересчёт не выдаёт награду дважды, а после выдачи правила и удаление челленджа защищены. Зачётный прогресс, суммы и места ограничены целью/верхней ступенью (7, 8 и 10 дней дают 7 и делят место), а реальные даты остаются в личной истории и дневной таблице. Приватные тренировки и Strava API исключаются как в остальных групповых/клубных режимах; ручные записи помечаются в таблице. Миграция `0054` добавляет явный маркер пилота `pilot_key = 'ritm_2027'`, чтобы кастомный `active_days` с теми же 3/5/7 не подменялся названием сезонного пилота. `ensure_pilot` проверяет дату старта в часовом поясе челленджа, повтор существующего пилота ничего не пишет, а после старта новые даты выбирает только владелец. Шаблон приглашения (`/challenges/{id}/invite-preview`, `services/challenge_invites.py`) собирает in-app, email HTML/text и Telegram из одной структуры и ничего не отправляет. Пилот «Войти в ритм» на 1–10 января 2027 года описан в `docs/rhythm-pilot.md`; автозапуска нет, только явный dry-run/apply.

### Движок ачивок и прогрессия

`services/achievements_engine.py` — единый каталог правил, баллов и уровней
(`0/10/25/45/70/100/145/200/280/400`). 30 приоритетных правил делятся на
регулярные (не больше 3 баллов за локальную неделю), разовые вехи и сезонные
челленджи; старые визуальные медали `MedalCollection` (56 целей) сохранены,
`swim2000` добавлена как новая ступень, пороги `160934.4 м` и плавания
`1500/1900 м` не менялись. Совпадающие награды связаны `visual_id` и не
выдаются дважды; `first_century_ride`/`marathon_finisher`/`comeback_14d`
используют старые ключи/визуалы. `green_week_90pct` по-прежнему требует
`90%` выполнения плана, перерасхода не больше `12%`, без чек-ина `5/5`, но
финализируется только для закрытой недели. Старый `challenge_finisher`
сохранён как исторический бейдж без баллов; новые финиши учитываются по
фактическому ID входа в челлендж и исторической дате, а не по дате проверки.

Награды идемпотентны по `(owner_id, occurrence_id)`: разовые —
`<key>:lifetime` (не зависит от часового пояса), регулярные — локальная неделя,
сезонные — ID входа/квартал. Миграция `0055` добавляет `occurrence_id`, `points`,
`kind`, `source` в `user_achievements`, настройки (`achievement_settings`),
подтверждения отдыха и сгруппированные in-app уведомления
(`achievement_notifications`); старые строки не удаляются. Реконсиляция
легаси-дублей и тихий backfill доступны через
`POST /achievements/backfill?dry_run=true|false` (dry-run откатывает savepoint,
исторические начисления не создают уведомлений). Живая проверка вызывается
после успешного канонического импорта в той же транзакции и ограничена
текущей и двумя предыдущими локальными неделями; архив проверяется один раз на
пакет. Приватные тренировки и Strava дают личные награды, но `can_share`
только при текущей публичной допустимости; чек-ины и отдых не шарятся.
Telegram — только opt-in настройка и preview/test без отправки; email не
добавляется. Прогресс показывается компактной карточкой на «Сегодня» и внутри
существующей `MedalCollection` на `/stats`, без второго экрана и без внешних
вызовов/AI. Подробности: `docs/superpowers/specs/2026-12-31-achievements-design.md`.

### Опросы, сообщения тренера и доступ

В карточке планового занятия переписка из `plan_workout_feedback` доступна
спортсмену, главному тренеру и тренеру соответствующей дисциплины. Сезон владеет
записями, а каждое чтение и отправка требуют существующего занятия с тем же
`workout_id`. Копия получает новый ID и отдельную историю. Отмена удаления
восстанавливает прежний ID и его обсуждение. Карточка фактической активности
открывает ту же переписку, что раздел «Чат с тренером».

`post_workout_surveys` (`rpe 1–10`, `feel 1–5`, `pain_flag`, `note`) и
`workout_feedback_messages` привязаны к активности составным ключом
`(activity_id, owner_id)`. Отвечать на опрос может только владелец; читать
опрос и переписку — владелец и любой со-тренер из `coach_athlete_links`.
Каждый запрос тренера берёт строку связи с `.with_for_update(read=True)`,
поэтому отзыв доступа сразу возвращает `403` даже со старым JWT.

`coach_showcase_entries` ссылается на `coach_athlete_links` составным внешним
ключом с `ON DELETE CASCADE`. Публичная `GET /coaches/{id}/showcase`:

- показывает кейс только при `consent_showcase = true` и действующей связи;
- вычисляет метрику на сервере (`plan_adherence_pct`,
  `challenge_completions`, `training_hours_12w`) и не принимает значение от
  клиента;
- при `anonymized = true` выводит `athlete-xxxxxxxx` (и заменяет email-адреса
  в `headline` на этот алиас), иначе email атлета, который дал согласие;
- отзыв согласия или связи мгновенно скрывает кейс; ответ отдаётся с
  `Cache-Control: no-store`, чтобы HTTP-кеш не показывал именной кейс после
  отзыва.

### Маршруты

Приватные маршруты требуют `Authorization: Bearer <JWT>`, фильтруют по
владельцу и получают `Cache-Control: no-store`. Ошибка схемы — `422` с
`{"detail": "Invalid social input"}` без эха входных значений. Публичная
`GET /c/{slug}` отдаёт `Cache-Control: public, max-age=60`; витрина тренера —
`Cache-Control: no-store`, потому что отзыв согласия должен действовать
немедленно. Приватных полей в публичных ответах нет.

| Метод и путь | Поведение |
| --- | --- |
| `GET/POST/PUT/DELETE /privacy-zones` | Зоны приватности владельца. |
| `POST /social/activities/{id}/publish`, `GET /social/cards` | Публичная карточка с обрезанным GPS; `409` для заблокированных и повторных. |
| `POST/GET /clubs`, `GET /clubs/{id}`, `POST /clubs/{id}/join` | Клуб, часовой пояс, членство. |
| `POST /clubs/{id}/challenges` | Челлендж клуба; четыре режима и призы. |
| `POST /challenges/{id}/join`, `POST /challenges/{id}/recompute` | Участие, согласие на розыгрыш и пересчёт зачёта. |
| `GET /challenges/{id}` | Свой прогресс, лидерборд, число участников. |
| `GET /c/{slug}` | Публичная витрина призового челленджа. |
| `GET /achievements`, `POST /achievements/evaluate` | Каталог, история и выдача новых ачивок. |
| `POST/GET /activities/{id}/survey` | Мини-опрос владельца; тренер только читает. |
| `POST/GET /activities/{id}/feedback` | Сообщения тренера и атлета. |
| `POST /coaches/{id}/showcase-entries` | Атлет публикует кейс при действующей связи. |
| `GET /coaches/{id}/showcase` | Публичная верифицированная витрина. |

Все мутации берут `pg_advisory_xact_lock(hashtextextended(...))` до блокировок
строк: ключи `social:<athlete>`, `club:<club>`, `challenge:<id>`,
`achievements:<athlete>`, `showcase:<athlete>`, `feedback:<activity>`.

### Проверка

```bash
uv run --no-sync pytest -sv apps/api/tests/test_migration_0005.py \
  apps/api/tests/test_social_challenges_achievements.py
./scripts/verify.sh
```

`test_social_challenges_achievements.py` — чёрные HTTP-тесты: обрезка домашней
зоны на реальной карте и отсутствие полей дневника, блок `strava_api`,
четыре режима включая часовой пояс клуба и `require_device_file`,
промокод/сертификат и публичная `/c/{slug}` без утечек, `green_week_90pct` с
негативными сценариями перебора и усталости, мгновенный `403` после отзыва
тренера, витрина с `consent_showcase`/`anonymized` и отзывом связи,
`no-store` и обезличенный `422`. `test_migration_0005.py` проверяет обратимость,
`eh_uuidv7()`, составные внешние ключи и ограничения режимов/призов.

## 13. Открытый шлюз ИИ-тренера

### Учётные данные и права

Миграция Alembic `0006` создаёт четыре таблицы с UUIDv7. В `api_tokens`
хранятся владелец, название, видимый префикс, уникальный SHA-256, набор прав,
срок действия, отзыв и время последнего использования. Секрет состоит из префикса
и 256 случайных бит. Только выпуск PAT или обмен OAuth-кода возвращает секрет.
Список токенов содержит метаданные. Успешная аутентификация одним SQL-запросом
проверяет хеш, срок и отзыв и обновляет `last_used_at`. Это работает одинаково
для HTTP и stdio, включая уже запущенный процесс клиента.

| Учётные данные | Доступ |
| --- | --- |
| Пользовательский JWT (`Actor`) | Выпуск и список `/api/v1/tokens`, отзыв по ID через DELETE, согласие OAuth, Starter Kit, список предложений, apply и reject |
| `read:wellness` | `get_state_window` и `GET /api/v1/ai/context/state-window`. Показатели, чек-ин и сводная нагрузка владельца на дату |
| `read:activities` | `get_training_history` и `GET /api/v1/ai/context/history`. Страница канонических активностей, длительность и дистанция по спорту, этапы мультиспорта. Координаты и исходные потоки исключены из ответа |
| `read:plan` | `get_methodology_guide` и `GET /api/v1/ai/context/plans`. Текущий план, три оси, пороги, ближайшие тренировки, навигатор методик и научные карточки |
| `propose:plan` | `propose_plan_diff` сохраняет предложение в буфер для решения владельца |

Владелец токена берётся из строки БД. Управление токенами и предложениями
использует отдельную JWT-зависимость. Приватные ответы, включая ошибки,
отдаются с `Cache-Control: no-store`. Ошибка валидации скрывает входные значения.

### Подключение по URL

Клиент начинает с `/api/mcp`. Ответ 401 содержит ссылку на метаданные
защищённого ресурса. Caddy передаёт discovery-запросы в API. Публичный origin
задаётся `WEBAUTHN_ORIGIN`, включая схему и порт. Для удалённой установки
укажите внешний HTTPS origin. [Спецификация авторизации MCP](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)

1. `/.well-known/oauth-protected-resource` и его вариант для пути
   `/api/mcp` сообщают URI ресурса и сервер авторизации.
   `/.well-known/oauth-authorization-server` публикует адреса регистрации,
   согласия и обмена, права и метод S256.
2. Публичный клиент регистрирует HTTPS или локальный loopback callback через
   `POST /api/v1/oauth/register`. База сохраняет в `oauth_clients` имя и точный
   список разрешённых callback URI. При авторизации для `http://127.0.0.1` и
   `http://[::1]` клиент может выбрать порт слушателя. Остальная часть URI
   должна совпасть с зарегистрированной строкой. Для `localhost` и HTTPS
   сверяется полный URI. [RFC 8252 §7.3](https://www.rfc-editor.org/rfc/rfc8252.html#section-7.3)
3. Клиент открывает `GET /api/v1/oauth/authorize` в браузере. Сервер проверяет
   регистрацию, URI, ресурс, права и PKCE. Страница согласия `/oauth/consent`
   показывает зарегистрированного получателя и запрошенные права. Если в браузере
   уже есть активный токен сессии (`eh_access_token` в `localStorage`), страница
   подтверждает доступ в 1 клик (а при `401` сбрасывает истёкшую сессию);
   иначе атлет входит на месте через **Email и пароль**, **Telegram Login
   OIDC** (`/api/v1/auth/telegram/start` → `/finish`) или **Passkey WebAuthn**
   (`/api/v1/auth/passkeys/login/start` → `/finish`). Полученный JWT передаётся в
   `POST /api/v1/oauth/authorize`. Браузер возвращает код и исходный `state` на
   проверенный callback.
4. `oauth_authorization_codes` связывает SHA-256 кода с владельцем, клиентом,
   фактическим callback (включая выбранный порт), правами и S256 challenge на пять минут. Обмен через
   `POST /api/v1/oauth/token` принимает стандартную форму с
   `grant_type=authorization_code` и PKCE verifier. Блокировка строки,
   проверка verifier, отметка `used_at` и выпуск `eh_oauth_` действуют в одной
   транзакции. Выданный токен действует один час и доступен для отзыва владельцем.

### MCP и Starter Kit

`POST /api/mcp` поддерживает JSON-RPC 2.0 по Streamable HTTP с JSON-ответами,
согласованием версии при initialize и пустым 202 на уведомления. `tools/list`
публикует схемы четырёх инструментов. `tools/call` проверяет право до валидации
аргументов. Нехватка права даёт HTTP 403 и JSON-RPC ошибку. История по умолчанию
возвращает 50 активностей, с `limit` от 1 до 200 и `offset`. Суммы по спорту
относятся к возвращённой странице. [Транспорты MCP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)

Для локального stdio запустите из корня установленного проекта:

```sh
PYTHONPATH=apps/api uv run --no-sync python -m endurance_api.mcp_server.server
```

Передайте `DATABASE_URL` и `ENDURANCE_API_TOKEN` через окружение клиента.
Одна строка stdin содержит одно сообщение, ответы идут отдельными строками stdout.
Локальный процесс использует те же обработчики и ту же БД, что и HTTP.

`GET /api/v1/ai/starter-kit?locale=ru|en` выдаёт JSON с `remote_mcp_url`,
готовыми секциями для клиентов в `client_configs`, `mcpServers` (HTTP и
локальный stdio), командой проверки подключения, системным промптом и
Markdown-скиллом. Шаблон содержит ссылки на переменные окружения. Если язык
опущен, учитывается язык запроса. Контекст берётся из плана на сегодня с самой
поздней датой начала и из порогов, действующих на сегодня. Без активного плана
стартовый профиль использует начальный стаж и цель «выносливость» до уточнения.
Отсутствующий порог остаётся `null`.

Для Claude Desktop, Cursor, Codex и OpenCode выберите транспорт из `client_configs`:

| Клиент | HTTP с OAuth | Локальный stdio из корня Endurance Hunters |
| --- | --- | --- |
| Claude Desktop | `client_configs.claude_desktop.custom_connector`: подключите в **Settings → Connectors → Add custom connector** по `remote_mcp_url` с OAuth PKCE | `client_configs.claude_desktop.claude_desktop_config_json` (`mcpServers.endurance`, без HTTP/URL-записей) для `claude_desktop_config.json` |
| Cursor | Объедините `client_configs.cursor.http` в `~/.cursor/mcp.json` | Объедините `client_configs.cursor.stdio` в `~/.cursor/mcp.json` |
| Codex | Добавьте текст `codex.http` в `~/.codex/config.toml` и выполните `codex mcp login endurance` | Добавьте текст `codex.stdio` в конфиг. Через `env_vars` клиент передаёт процессу `ENDURANCE_API_TOKEN` и `DATABASE_URL` |
| OpenCode v2 | Добавьте объект `opencode.http` в `opencode.json`, объединив записи `mcp.servers`. Сервер `endurance` использует тип `remote` | Добавьте объект `opencode.stdio` так же. Для типа `local` клиент разрешает ссылки `{env:…}` из окружения при запуске |

Оба HTTP-варианта используют тот же URL, что и `remote_mcp_url` / `mcpServers.endurance-http`.
Форматы описаны в [руководстве Claude Custom Connectors](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp),
[руководстве Codex](https://learn.chatgpt.com/docs/extend/mcp?surface=cli#configure-with-configtoml) и [схеме OpenCode](https://opencode.ai/config.json).

### Предложение, решение владельца и Undo

`propose_plan_diff` получает `plan_id`, `operation` и поля операции.
Для `shift_plan` указывается `weeks` (1–12). Для `add_workout` нужны
`scheduled_date`, `sport`, `name`, `workout_dsl`. Оба варианта поддерживают
`summary`, `override` и `override_reason`. Планировщик проверяет стаж,
методику и недельный скачок нагрузки свыше 12%. ИИ может указать методику
предложения в полях `season_structure` и `intensity_distribution`. Сервис
проверяет ограничения и для текущего плана, и для заявленной методики. Предпросмотр сдвига перечисляет
старые и новые даты, предпросмотр добавления разрешает DSL и цели по порогам
на дату тренировки. В `ai_plan_proposals` записываются запрос, diff,
предупреждения и статус `pending`.

Владелец читает `GET /api/v1/ai/proposals` и отправляет
`POST /api/v1/ai/proposals/{id}/apply` или `reject`.
При подтверждении сервис берёт блокировку планировщика атлета и строку
предложения, повторяет проверки и сравнивает актуальный diff с исходным.
Смена статуса, запись календаря и снимок атомарны. Операции снимка
`ai_proposal_shift` и `ai_proposal_add_workout` хранят соответственно
прежнее состояние тренировок и ID созданной строки. Обычный
`POST /api/v1/plans/{id}/undo` восстанавливает даты или удаляет добавленную
плановую тренировку, сохраняя последующие добавления и завершённую историю.

Составные FK связывают предложение с планом и токеном владельца, а снимок —
с тем же планом и владельцем. Удаление токена или Undo обнуляет только ссылку.
При откате к `0005` сохраняются календарь и строки снимков. Для совместимости
с ограничением старой схемы типы снимков преобразуются в `apply_shift` и
`manual`. Для отмены добавленной ИИ тренировки в версии приложения `0005`
сначала выполните Undo в версии с поддержкой `0006`.

Цикл миграции, составные FK, JWT и scoped-права, PKCE, подтверждение,
Undo, персонализация и stdio проверяются на PostgreSQL 17 + TimescaleDB в
`tests/test_migration_0006.py` и `tests/test_mcp_and_scoped_tokens.py`
в `apps/api`. Полная проверка — `./scripts/verify.sh`.

### Встроенный ИИ-тренер: диалоги и архив (миграция `0042`)

Переписка встроенного тренера сгруппирована по владельцу в таблице
`ai_coach_threads` (`id`, `owner_id`, `title`, `created_at`, `updated_at`,
`archived_at`). Каждое сообщение `ai_coach_messages` привязано к `thread_id`
(`ON DELETE CASCADE`); при миграции `0042` существующие сообщения без `thread_id`
переносятся в один стартовый диалог на пользователя с заголовком из первого
сообщения (миграция идемпотентна для баз, где схема диалогов уже была создана).

- `GET /api/v1/ai/coach/threads` возвращает активные (`archived_at IS NULL`)
  диалоги с числом сообщений и превью последнего сообщения.
- `POST /api/v1/ai/coach/threads` создаёт пустой диалог; `POST /api/v1/ai/coach/chat`
  без `thread_id` создаёт новый диалог автоматически, а с `thread_id` дописывает
  в существующий активный диалог.
- `GET /api/v1/ai/coach/messages` принимает `thread_id`, `limit` (по умолчанию
  200, максимум 500) и `before_id` для постраничной подгрузки ранней истории.
- Кнопка «Новый диалог» в интерфейсе начинает новый тред без удаления прежнего.
  `DELETE /api/v1/ai/coach/threads/{id}`, `POST /api/v1/ai/coach/threads/{id}/archive`
  и `DELETE /api/v1/ai/coach/messages` выполняют мягкую архивацию
  (`archived_at = now()`): строки сохраняются в PostgreSQL до удаления аккаунта.
  Для контекста LLM на фронте отправляются последние 30 сообщений, при этом вся
  история остаётся доступной пользователю и серверу.

## 14. Фронтенд PWA: спокойное окно, Pro-аналитика и маршруты

### Маршруты, сессия и клиент API

Интерфейс собран на React 19 + Vite 6 без сторонних UI-, роутер- и
чарт-библиотек. Клиентский роутер (`apps/web/src/router.tsx`) использует
History API и `popstate`, поэтому переходы не перезагружают страницу, а URL
остаётся публикуемым. Прямые маршруты:

| Маршрут | Назначение | Видимость |
| --- | --- | --- |
| `/`, `/today` | `TodayWindowPage`: окно дня без визуального шума | приватная |
| `/calendar` | `CalendarAndNavigatorPage`: сезон, DSL, пороги, сдвиг, предложения ИИ | приватная |
| `/library` | `MethodologyPage`: три оси, навигатор, наука, коллекции | публичная |
| `/clubs` | `SocialClubsPage`: зоны, карточки, клубы, челленджи, ачивки, опросы, чат | приватная |
| `/pro` | `ProAnalyticsPage`: все графики | приватная |
| `/settings` | `SettingsIntegrationsPage`: приоритет, импорт, токены, Starter Kit | приватная |
| `/c/:slug` | публичная витрина призового челленджа | публичная |
| `/coaches/:id/showcase` | публичная витрина тренера | публичная |
| `/oauth/consent` | существующая страница согласия OAuth 2.1 | приватная |

Сессия — по-прежнему JWT в `eh_access_token` (`localStorage`); `eh_user_id`
хранит владельца для форм согласия. `apps/web/src/api.ts` — единый типизированный
клиент: прокидывает `Authorization: Bearer`, при `401` очищает истёкшую сессию и
посылает событие `eh-session-cleared`, чтобы шапка не показывала занятую сессию.
`409` сохраняет структуру `detail` (нарушения Guardrails или предупреждения
часов), `422` показывает обезличенное сообщение сервера, `204` возвращается как
`undefined`. Вход: Email (подтверждение почты → пароль ≥ 12 символов), Passkey
WebAuthn и Telegram Login OIDC; все три используют реальные маршруты
`/api/v1/auth/*` и сохраняют JWT только после успешного ответа.

### Анти-шумовой принцип: `TodayWindowPage` против `ProAnalyticsPage`

`TodayWindowPage` не импортирует ни одного компонента графиков и не создаёт
`<svg>`. На первом экране ровно два предложения разбора (`data-sentence`):
«Вчера» по `load.day` ответа `/api/v1/state-window?date=<вчера>` и «Сегодня»
по вердикту того же окна на текущую дату; при отсутствии сессии или данных
показывается спокойный стартовый текст. Баланс «План ↔ Факт» в карточке берёт
сегодняшнюю дату, а не вчерашнюю. Ниже —
одна сводная карточка: вердикт дня, баланс «План ↔ Факт ↔ Ресурс» (сон,
HRV/RHR с z-оценкой личной нормы, дневной стресс) и чек-ин на 10 секунд
(`PUT /api/v1/state-window/checkin`: усталость 1–5, качество сна 1–5, заметка).
Пропуск показывается как «нет данных», а не как ноль.

Все многосерийные графики живут только на `/pro` в `ProAnalyticsPage` и
рисуются компактными SVG-компонентами (`components/charts.tsx`):

- `CTL / ATL / TSB` — экспоненциальные средние по минутам тренировок за 42 и
  7 дней и их разница. Без мощности это честная нагрузка по времени, а не TSS;
  подпись графика прямо это говорит.
- `MMP` — пиковые средние мощности по окнам 5/15/60/300/1200/3600 с из
  измеренных 1-секундных отсчётов за 90 дней
  (`GET /activities/summary/power-peaks`). Сервер отдаёт только шесть пиков,
  сырые потоки наружу не уходят; разрыв в записи рвёт окно, поэтому пропуск
  никогда не усредняется с соседними секундами и остаётся `null`.
- `MMPace` — огибающая лучших средних темпов беговых активностей по
  длительности.
- Зоны — оценка времени по средней скорости бега относительно действующего
  порогового темпа; без порога или беговых активностей панель говорит об этом.
- GPS — проекция `clipped_track` уже обрезанной публичной карточки в SVG;
  сетевые карты и тяжёлые зависимости не нужны, offline/self-host работает.

### Экраны и их API

`CalendarAndNavigatorPage` создаёт и читает сезонные планы (`POST/GET /plans`),
показывает 3 независимые оси (`/methodology`), навигатор «Стаж × Цель»
(`/methodology/navigator`, `/methodology/availability`) с явным запретом
`norwegian_threshold` и `block` для новичка, карточки науки и коллекции.
Конструктор тренировки принимает текстовый DSL и быстрые блоки, проверяет
совместимость модели часов через `/workouts/preview-device` (Garmin, Wahoo,
COROS, Suunto, Apple Watch) и показывает коды предупреждений, включая
`wahoo_dual_target`. Кнопка экспорта сохранённой тренировки сначала шлёт её
собственный DSL и дату тренировки в `/workouts/preview-device` с выбранной моделью часов. При
предупреждениях экспорт `.fit/.zwo/.erg/.mrc/.ics` ждёт явного подтверждения,
а несовместимая модель блокирует его. Смена часов, формата или плана отменяет предыдущий запрос и сбрасывает подтверждение. Серверный `409` на
`/plans/{id}/workouts/{id}/export` также требует `acknowledge_warnings=true`.
Все плановые ручки получают `?locale=ru|en`, поэтому тексты предупреждений и
Guardrails совпадают с языком интерфейса. Пороги версионируются
(`/thresholds`), сдвиг недели идёт через `preview-shift` → `apply-shift` →
`undo`, а входящие предложения ИИ (`/ai/proposals`) показывают diff
«было → стало», включая поля новой тренировки (`before`/`after` для
`add_workout`), и кнопки `apply`/`reject`.

`SocialClubsPage` держит дневник и публичные карточки раздельно: приватные
GPS-зоны, публикация с предупреждением об обрезке и блокировкой `strava_api`
(`auto_share_blocked`), лента `/social/cards`, клубы, 4 режима челленджей,
ачивки, мини-опросы (`survey`) и чат тренера (`feedback`). Публичная
страница `/c/:slug` читает `/api/v1/c/{slug}`: цель, таймер до розыгрыша,
участники и лидерборд из обезличенных `athlete-xxxx`. Вошедший атлет ставит
там же согласие на обезличенную строку и вступает в челлендж
(`POST /challenges/{id}/join`); промокод или сертификат показываются только
при выполненной цели и действующем согласии. После отзыва согласия API возвращает пустые поля награды. Повторное согласие открывает ранее выданный приз при выполненной цели. `CoachShowcasePage` читает
`/coaches/{id}/showcase` (кейсы с `verified: true`, `plan_adherence_pct`,
`challenge_completions`, `training_hours_12w`) и хранит согласие атлета через
`POST /coaches/{id}/showcase-entries`; со-тренеры выдаются и отзываются через
`PUT/DELETE /athletes/{id}/coaches/{coach_id}`.

`SettingsIntegrationsPage` управляет приоритетом источников
(`GET/PUT /state-window/priority`), загрузкой `.fit/.gpx/.tcx` и разъединением
дублей (`/activities/upload`, `/activities/{id}/unmerge`), импортом Open
Wearables JSON, подключением Intervals.icu (OAuth-токен или API-ключ и ID атлета
хранятся в зашифрованном виде и переиспользуются для импорта и отправки), scoped
токенами (`POST/GET/DELETE /tokens`) и кнопкой `AI Coach Starter Kit`
(`GET /ai/starter-kit`): вкладки Claude Desktop, Cursor, Codex, OpenCode с
готовыми конфигами, промптом и командой проверки; в шаблонах только переменные
окружения. Для Codex сервер отдаёт две отдельные TOML-строки (`http` и
`stdio`), и интерфейс показывает их как готовые блоки `config.toml` с
раздельным копированием, а не как JSON.

### Локализация, PWA и тесты

`ru.json` и `en.json` должны содержать одинаковые ключи; `locales-parity.test.ts`
сравнивает полный набор ключей и непустые значения, поэтому забытая строка
ломает сборку проверок. Переключатель `RU / EN` меняет `i18n.changeLanguage` и
`document.documentElement.lang`. PWA-манифест лежит в
`apps/web/public/manifest.webmanifest` вместе с `icon.svg`; Vite копирует оба
файла в `dist/`, Caddy отдаёт их статикой, а `index.html` подключает
`<link rel="manifest">`.

Запустить проверки можно через `./scripts/verify.sh`. Для сборки статических файлов
выполните `cd apps/web && corepack pnpm build`. Порядок запуска и проверки Docker
Compose описан в [README](README.md).

## 15. Импорт истории из подключённых сервисов и устройств

Ручной импорт файлов принимает несколько тренировок с отдельным результатом для каждого файла. Для ZIP-экспорта Strava служит `POST /api/v1/activities/import-archive`. Обрабатываются FIT/GPX/TCX в каталогах activities, в том числе упакованные в gzip. Файлы читаются внутри архива. Каждая запись проходит существующую проверку формата, сохранение оригинала, дедупликацию и отдельную транзакцию. Ответ содержит числа новых, совпавших и пропущенных записей и имена файлов с ошибками. Размер архива и суммарных обрабатываемых данных ограничен 512 МиБ, число записей ZIP — 20 000, размер отдельной тренировки задаёт MAX_UPLOAD_MB.

Для Open Wearables есть маршрут состояния привязки и загрузка по запросу атлета за период до 31 дня. Сервер отправляет ключ только на настроенный адрес HTTPS, выбирает удалённый UUID по локальному атлету и читает страницы до записи в БД. Сведения о сне, восстановлении, стрессе и дневных рядах обрабатывает действующий адаптер с проверками происхождения и единиц.

В мосте Intervals.icu флаг `include_wellness` добавляет к активностям дневные записи за выбранные даты. Доступные сон, RMSSD, SDNN и пульс покоя сохраняются с указанием Intervals.icu. Результат импорта показателей возвращается отдельно.

Миграция 0007 сохраняет идентификатор занятия Intervals.icu на атлета. Опциональный plan_id добавляет занятия с известной длительностью в выбранный сезон. Используется местная дата календаря, открытая интенсивность и обычная проверка допустимой нагрузки. Для последовательностей интервалов с фиксированным временем переносятся заданные цели мощности в ваттах или процентах FTP и пульса в уд/мин. Событие с неподдержанной целью, рампой или повтором целиком попадает в число пропущенных. Повторная выгрузка сохраняет изменения пользователя.

Миграция 0008 разрешает источник open_wearables для приватных тренировок. История содержит длительность между началом и концом, а также отдельно время движения, когда его передал провайдер. Повтор определяется по паре удалённый пользователь/тренировка. Обычная дедупликация находит пересечения с файлами часов. POST /api/v1/integrations/open-wearables/apple-health принимает export.xml до 200 МиБ для привязанного пользователя и возвращает 202 после подтверждения очередью. Дневные записи и тренировки затем загружаются обычным запросом периода.

GET /integrations/open-wearables/providers объединяет каталог облачных сервисов с действующими связями атлета. POST /integrations/open-wearables/connect/{provider} проверяет доступность провайдера и возвращает HTTPS-адрес входа производителя. Идентификатор атлета и адрес возврата выбирает сервер.

## 16. Недельный календарь и изменение одного занятия

GET /calendar/athletes возвращает учеников по действующим связям. GET /calendar/week читает семь локальных дней в выбранной зоне IANA, сезонные блоки, план и канонические активности. Для со-тренера по дисциплине действуют фильтр спорта и блокировка строки разрешения на время чтения. Приватные источники и показатели здоровья в календарь тренера не попадают. Владелец, главный тренер и тренер соответствующей дисциплины могут просмотреть и применить изменение занятия. Роль assistant даёт просмотр недели.

Только владелец может вызвать `PUT /calendar/{owner}/plans/{plan}/workouts/{workout}/match`. Таблица `workout_matches` (0021) хранит выбор и его версию отдельно от статуса занятия. В режиме `manual` календарь сначала резервирует видимые пары того же локального дня и дисциплины во всех сезонах. В режиме `unlinked` занятие исключено из подбора до смены решения. Возврат в `auto` сохраняет новую версию для защиты от устаревших запросов. Под блокировкой планировщика сервер сверяет версии занятия и выбора. При конфликте версий или попытке занять чужую ручную пару отвечает 409. Валидность прежнего назначения при записи проверяется в зоне, где его создали.

Маршруты /calendar/{owner}/plans/{plan}/workouts/{workout}/preview и /apply проверяют дату, DSL, версию занятия, роль и недельную нагрузку. Изменение сохраняет снимок в действующем механизме планировщика. Для /undo требуется ID последнего снимка того же занятия. При рекомендации отдыха на главной атлет выбирает занятие, просматривает изменение и может отменить его после записи.

В недельной сетке добавление шаблона и копирование запланированных занятий используют `POST /calendar/{owner}/plans/{plan}/entries`. Сервер проверяет текущие права, версию каждого копируемого занятия, дату сезона и ограничения нагрузки. Пакет сохраняется одной транзакцией. Миграция 0012 добавляет таблицу личных шаблонов для `/calendar/templates` и квитанции операций для повтора запроса и адресной отмены. Квитанция хранит версии созданных строк. Если одну из них уже изменили, отмена возвращает конфликт и сохраняет пакет. Для переноса между днями используется существующая операция изменения занятия.

## 17. Измерения Pro

Для выбранной тренировки /activities/{id}/performance выбирает один ряд внутри группы дублей и делит его по разрывам секундной шкалы. Метрики вычисляет endurance_core. Порог выбирается на дату тренировки, сохраняются пропуски и отдельно показывается число отсчётов. Отсутствие нужного канала оставляет баллы нагрузки и дрейф пустыми. Миграция 0009 и последующие загрузки сохраняют измеренную высоту точки. Старым отсчётам высота не присваивается. График зарегистрированных минут строится по всем каноническим активностям периода отдельным маршрутом /activities/summary/recorded-volume. До первой тренировки график пуст. Неизвестная длительность не преобразуется в ноль. Карта показывает трек выбранной карточки и соединяет только соседние отсчёты с непрерывным временем.

### Клубные карточки и зачёт подъёма

Календарная дата активных челленджей вычисляется в часовом поясе клуба. Зачёт набора высоты суммирует положительные изменения между соседними секундными измерениями одной дисциплины. Для группы дублей выбирается одна запись с наибольшим покрытием. Скачок высоты во время разрыва сигнала в результат не входит.

Фото, реакции и комментарии доступны по тем же правам, что и карточка. Блокировка исходной активности закрывает чтение вложений и обсуждения. Сервер хранит уменьшенный JPEG без метаданных исходника. Повтор запроса поддержки и повтор комментария с тем же идентификатором сохраняют одну запись.

### Garmin Connect

Плановые занятия из Garmin Connect поступают через [публикуемый календарь Garmin Connect](https://support.garmin.com/en-CA/?faq=UVAoDoRAgl1d75WQc4aGEA). Для персональной установки нужны `GARMIN_PERSONAL_OWNER_ID` или `GARMIN_PERSONAL_ALLOW_ALL=true`, `GARMIN_VAULT_KEY` и миграция `0033`. Личный ключ Garmin для чтения календаря не требуется. В веб-версии Garmin Connect владелец открывает «Календарь» → «…» → «Опубликовать календарь», затем вставляет ссылку в дневнике в разделе «Настройки» → Garmin Connect → «Календарь Garmin Connect». Любой, у кого есть ссылка, может прочитать календарь. Не пересылайте её в чат и не добавляйте в журналы.

Сервер принимает адрес экспорта только с `connect.garmin.com` по HTTPS, хранит его в зашифрованном виде с привязкой к владельцу и отдельно сохраняет даты и названия на ближайшие 30 дней. Для занятий со временем используется часовой пояс браузера при подключении. Владелец видит их на «Сегодня» и в своей неделе с пометкой «План Garmin». События не создают местных тренировок и не добавляют нагрузку. API недели и утра возвращает в `garmin_events` только дополнительные события. Каждая видимая местная тренировка, включая импорт из Intervals.icu, исключает из ответа одно событие с той же датой и полным названием без учёта регистра и лишних пробелов. Для недели учитывается выбранный сезон без пропущенных занятий, для утра — запланированные занятия всех сезонов. Сохранённый календарь Garmin остаётся без изменений. Первое чтение происходит при подключении, затем каждые шесть часов и по кнопке. При ошибке сохраняются последние доступные данные. Отключение в дневнике удаляет местные данные подписки. Чтобы отозвать ссылку, отмените публикацию в самом Garmin Connect. Отправка собственных плановых занятий в Garmin при подключённой прямой отправке идёт автоматически при изменении плана; файл FIT, ручная отправка недели/занятия и Intervals.icu остаются запасными способами.

Карточка Garmin в настройках показывает готовность OAuth по каталогу Open Wearables. При первом согласии на подключение сервер создаёт учётку upstream с псевдонимным внешним ID и сохраняет связь с атлетом в `wearables_links`. Существующие назначения `OPEN_WEARABLES_USERS` приоритетны. Для публичного входа нужны выданные Garmin ключи Activity и Health, зарегистрированный HTTPS callback Open Wearables и разрешённый адрес возврата `WEBAUTHN_ORIGIN/settings`. Исторические данные зависят от уровня доступа приложения. [Программа Garmin](https://developer.garmin.com/gc-developer-program/overview/)

На персональной установке владелец задаёт `GARMIN_PERSONAL_OWNER_ID` равным UUID выбранной учётки EH и пересоздаёт сервис api. Поле личного ключа видно только этому спортсмену. За один запрос загружаются сводки занятий, дневные показатели и сон за 1–31 день с глобального сервера Garmin. При включённом сохранении база хранит личный ключ в шифротексте Fernet, привязанном к UUID. Для этого оператор один раз задаёт `GARMIN_VAULT_KEY` (ключ Fernet из 32 случайных байт в URL-safe base64) и хранит его отдельно от резервной копии базы. После утраты этого секрета нужно заново ввести личный ключ. Токен Garmin кешируется в памяти процесса до истечения JWT (с запасом минута), поэтому частая фоновая проверка не тратит лишние обмены ключа. Для независимого импорта поддержаны файлы занятий FIT и дневные или ночные отчёты Garmin JSON. [Справка Personal API](https://developer.garmin.com/gc-developer-program/personal/personal-faq/)

Отправка из карточки планового занятия через Intervals.icu использует сохранённое подключение владельца (OAuth bearer-токен или API-ключ, либо разовый ключ из запроса). Один внешний ID сохраняется при повторной отправке и изменении занятия. Ответ означает принятие календарём Intervals.icu. Доставку на часы выполняет подключение Intervals.icu к Garmin Connect.

Прямая отправка в Garmin Connect без Intervals.icu использует приватный `workout-service` Garmin Connect (формат токенов `garminconnect` 0.3.2, MIT): в «Настройки → Garmin Connect → Прямая отправка в Garmin Connect» можно войти почтой и паролем Garmin Connect (с одноразовым MFA-кодом, пароль не сохраняется) или вставить готовый токен из `~/.garminconnect_base64` / `~/.garminconnect/garmin_tokens.json`. Ожидающий MFA-вызов живёт в памяти процесса 10 минут; при перезапуске API вход нужно начать заново. Личный ключ Garmin Personal API для отправки не подходит — он только читает данные. Миграция `0034` хранит токен по спортсмену в шифротексте `GARMIN_VAULT_KEY` и квитанции доставки. Сервер загружает JSON тренировки из DSL (повторы, время/дистанция, мощность, темп, пульс, вторичный темп в плавании; для велосипедной мощности используется каноническая цель `power.zone` с ID 2), ставит её в календарь на нужную дату и при изменении занятия снимает старую запись и удаляет старый шаблон, читая `workoutScheduleId` из ответа Garmin. При подключённой прямой отправке новые, изменённые, перенесённые, пропущенные и удалённые занятия из календаря, ИИ-предложений, доступности и смены плана синхронизируются автоматически (ошибка Garmin не отменяет локальное сохранение и пишется в лог); ручные кнопки недели и занятия остаются запасным путём. Повторная отправка неизменённого занятия ничего не дублирует. Силовые тренировки прямой JSON-экспорт пропускает. Клик по карточке плана Garmin загружает детали запланированной тренировки на этот день из Garmin Connect (`GET /integrations/garmin/calendar/workouts?day=…`). Токен обновляется через DI-эндпоинт Garmin и не возвращается в API и логи. Это неофициальный канал Garmin Connect, поэтому он может измениться; запасными остаются файл FIT и Intervals.icu. [Контракт отправки Intervals.icu](https://forum.intervals.icu/t/uploading-planned-workouts-to-intervals-icu/63624)

Garmin Personal также читает ночную сводку HRV за выбранный период. Для RMSSD используется поле `lastNightAvg`; недельное среднее и максимальное пятиминутное значение не участвуют. Недоступность этой сводки отражается в результате импорта. Миграция 0016 расширяет дневные измерения диапазоном пульса, средней SpO₂, частотой дыхания в бодрствовании, оценкой сна и Body Battery при пробуждении. Сохраняются только переданные значения. [Контракт Garmin Personal API](https://developer.garmin.com/gc-developer-program/personal/swagger-docs/)

Миграция 0038 добавляет очередь загрузки FIT. При автообновлении синхронизация с сохранённым ключом ставит в очередь записи без точек с привязкой к источнику и версии ключа. Отдельный обработчик берёт одну запись за цикл, сверяет время старта и добавляет мощность, пульс, скорость и высоту к существующей приватной тренировке. Файл и координаты не сохраняются. При сбоях остаётся сводка, а при HTTP 429 все расписания Garmin Personal этого спортсмена ставятся на паузу.

Миграция 0039 добавляет гигиену аналитики (`activities.exclude_from_analytics`, `activities.analytics_threshold_date`) и происхождение порогов (`threshold_versions.source`, `basis`, а также метрики `max_hr_bpm`, `tte_sec`, `weight_kg`). В Rust-ядре добавлены чистые детерминированные функции `compute_mmp_curve` (13 расширенных окон 1 с–90 мин), `compute_power_zones_7` (7 вело-зон Coggan по FTP), `compute_hr_zones_5` (5 зон пульса по LTHR с откатом на %ЧСС макс), `compute_ef_trend` (медианы 4 и 12 недель, личный межквартильный коридор и вердикт) и `estimate_ftp_tte` (открытые оценки FTP/TTE с основанием). В API добавлены сводки `/api/v1/activities/summary/zones`, `/summary/ef-trend`, `/summary/ftp-estimate` и операции `PATCH /activities/{id}/analytics`, `POST /activities/{id}/recalculate`; в Pro-вкладке отображаются кривая выбранной тренировки против 12 недель с переключателем Вт / Вт/кг, зоны, EF-тренд и ручное подтверждение FTP/TTE с историей 12 недель.

Миграция 0041 расширяет `threshold_versions` спорт-специфичными метриками пульса (`running_threshold_hr_bpm`, `running_max_hr_bpm`, `cycling_threshold_hr_bpm`, `cycling_max_hr_bpm`, `swimming_threshold_hr_bpm`, `swimming_max_hr_bpm`) с фоллбеком на общие значения и добавляет `users.target_preferences` (`PATCH /api/v1/profile`) для выбора ориентира целей по видам спорта. В `workout_dsl` введены отдельные кривые зон Z1–Z5 для вело (CP/FTP), бега (темп/CP), плавания (CSS) и пульса (LTHR), а в `workout_templates` — встроенный двуязычный каталог из 44 выносливостных шаблонов (`GET /api/v1/methodology/templates`, `WeekPlanner`, `/library`, `get_methodology_guide`) с фильтрацией и предупреждениями для новичков и гидом по порогам.

Миграция 0017 добавляет garmin_keys и garmin_health_reports. Обе таблицы привязаны к спортсмену. Подробная загрузка сохраняет отдельный документ Garmin на каждый день и раздел. В настройках доступны дневные значения и выгрузка JSON. Удаление ключа останавливает фоновую загрузку, ранее полученные отчёты доступны. При включённом автообновлении отдельный цикл каждые 15 минут проверяет новые тренировки за сегодня и вчера в часовом поясе спортсмена запросом списка активностей (обычно одним, с пагинацией при 100+ записях), а другой цикл раз в шесть часов обновляет сон, дневные показатели и HRV; подробные отчёты за вчера загружаются раз в сутки без повторного запроса активностей. Оба цикла проверяют сроки каждые 30 секунд, не блокируют друг друга и слушают сигнал остановки; перед каждым HTTP-запросом проверяется сохранённая пауза. После долгой паузы курсоры `activity_synced_through` и `full_synced_through` догоняют пропущенные дни порциями по 20 дней без пропуска старых дат, а пропущенные подробные отчёты загружаются по одному дню (до 7 дней за запуск). Если Garmin отвечает 429 (в фоне или вручную сохранённым ключом), оба расписания и подробные отчёты откладываются от момента ответа по `Retry-After` (секунды или HTTP-дата) или `retryInSeconds` без сокращения задержки, а без указанной задержки — на час; пауза сохраняется и блокирует ручное обновление. Миграция 0036 хранит `next_activity_sync`, `activity_synced_through`, `full_synced_through`, `rate_limited_until` и `key_version`; запоздавший ответ старого ключа не отключает автообновление и не ставит паузу новому ключу. Блокировка строки в PostgreSQL при захвате срока не даёт нескольким процессам взять один и тот же запуск.

«Моё утро» сравнивает каждый показанный показатель с историей спортсмена за 30 предыдущих календарных дней. Одна выборка дневных измерений обслуживает и базу восстановления, и отображение диапазонов. Сравнимы только записи с совпадающими провайдером, приложением, происхождением, моделью и ID устройства. В personal_ranges передаются число дней и 10-й и 90-й процентили с линейной интерполяцией. Границы появляются с 14 измеренных дней, в том числе при постоянном значении.

## 18. Связки (Training Pods), пакетный MCP и упаковка v0.1.0

- **Связки (`0018_training_pods.py`, `/api/v1/pods`):** закрытые мини-группы от 2 до 6 участников с входом по коду приглашения (`invite_code`) и блокировкой `pg_advisory_xact_lock`. Доска `/api/v1/pods/{pod_id}/board` возвращает только статус выполнения собственного плана каждого участника за 7 локальных дней связки (`completed_plan`, `rest_day`, `planned_pending`, `missed`, `extra_session`), 7-дневный процент выполнения плана (`None` при отсутствии плановых тренировок) и короткие заметки поддержки до 280 символов. Сон, HRV, пульс покоя, стресс, GPS и email не попадают в схему и ответы.
- **MCP-тренер (`0019_mcp_week_proposals.py`, `ai_starter_kit.py`, `ai_proposals.py`):**
  - `PUBLIC_ORIGIN` (или `OAUTH_ISSUER`, с откатом на `WEBAUTHN_ORIGIN`) задаёт публичный адрес OAuth-издателя и `/api/mcp` для облачного и self-host размещения.
  - `get_methodology_guide` принимает опциональные `day`, `from_date`, `to_date`, `plan_id` и возвращает `all_plans`, `meso_blocks` и `planned_workouts` (до 60 записей в диапазоне).
  - `propose_plan_diff` поддерживает `edit_workout` (правка существующего занятия на месте) и `plan_week` (пакет 1–14 тренировок с опциональным `replace_dates`, проверкой суммарного порога нагрузки >12% по всем затронутым неделям и единым атомарным `Diff & Undo`).
  - Приватные факты атлета (`0022_athlete_facts.py`, `/api/v1/athlete-facts`) редактируются в настройках (ru/en); `get_state_window` и `get_methodology_guide` возвращают только активные факты владельца токена в поле `athlete_facts`. В клубы, Training Pods, челленджи и публичные карточки они не попадают.
  - Теги условий (`0023_condition_tags_and_rpe.py`: `tags` в `subjective_checkins` и `activities`, `rpe` 1–10 или `None`, `interval_rpe` JSONB) сохраняются через чек-ин и `PATCH /api/v1/activities/{id}/context`; `get_state_window` и `get_training_history` отдают их, а публичные карточки и Training Pods — нет.
- **Демо-наполнение (`endurance_api.seed_demo`), гостевой демо-вход и Waitlist (`0020_cloud_waitlist.py`):** идемпотентный модуль наполняет реалистичный профиль (30 дней сна/HRV/стресса, сезон с мезоблоками, активности и Связку `DEMO2026`). При явном `DEMO_MODE=true` маршрут `GET /api/v1/public/status` сообщает о включённом демо, а `POST /api/v1/auth/demo` выдаёт сессию демо-спортсмена в один клик (при `DEMO_MODE=false` возвращает `404`). `POST /api/v1/waitlist` идемпотентно сохраняет заявки (`email`, `role: athlete|coach`, `locale`, `note`) на ранний доступ к облаку v0.2 без раскрытия чужих записей.

## Протокол сообщества v1

Миграция `0044` добавляет схему `community`. Спортивный профиль получает отдельный UUID и псевдоним. Единственная внешняя связь ведёт к владельцу в `public.users`. Для расчёта общего рейтинга сервер читает только записи сообщества. Миграция `0045` создаёт на стороне дневника таблицы `community_links` и `community_outbox`. Разделение внутри одного приложения логическое. Для полной изоляции общий сервер разворачивают отдельно со своей БД. Статус подписки, лимиты ИИ и аналитика посещений не влияют на участие.

- На общем сервере включают `COMMUNITY_HUB=true`. На остальных установках указывают только `COMMUNITY_URL` с HTTPS-адресом. Приложение открывает только исходящие соединения и не следует перенаправлениям. За обратным прокси нужно ограничить частоту запросов выдачи и обмена кодов, особенно если API видит только внутренний адрес прокси. По умолчанию обмен выключен.
- В интерфейсе дневник обращается к `/api/v1/community`. Для связи с сервером используется [публичный протокол](../../ARCHITECTURE.md#community-protocol-v1) с префиксом `/api/v1/community-hub`. После явного создания профиля спортсмен подтверждает одноразовый код за 10 минут. Приложение обменивает свой закрытый код на отдельное разрешение до отзыва. Сервер хранит хеш токена, дневник шифрует его с привязкой к владельцу и адресу. Смена ключа подписи может потребовать повторной привязки. Установка может читать зачёты, вступать в них, добавлять и отзывать результаты. Управление профилем и устройствами требует входа на общем сервере.
- Вступление ничего не отправляет из дневника. Пользователь отдельно подтверждает вклад каждой тренировки. Локально видны дата и время. В зачёт челленджа на дистанцию уходят только день в часовом поясе челленджа, вид спорта, дистанция в целых метрах и отпечаток. Профиль, дисциплина и точный момент старта в UTC определяют отпечаток. Он помогает исключать повторы, не подтверждает подлинность и не гарантирует анонимность. При несовпадении времени на двух устройствах возможны дубли. Конфликт дистанций или дат при одинаковом отпечатке даёт 409. Участникам доступны псевдонимы и итоговые суммы, детализация тренировок доступна только самому спортсмену.
- Перед сетевой отправкой дневник фиксирует в БД ссылку на тренировку и хеш подтверждённых полей. При повторе и фоновой проверке заново проверяет владельца и все объединённые источники. Приватный источник, включая `strava_api`, потеря тренировки или изменение её данных вызывают отзыв. После подтверждённого отзыва сервер удаляет день и метры, оставляя отметку против запоздалого повтора. Такой повтор получает 410. Если доступ к установке отозван раньше доставки, завершить отзыв можно на общем сервере или после повторной привязки к тому же профилю.
- Общий сервер считает место, командную сумму и достижение по действующим вкладам. Первый общий челлендж — 5 км бега за неделю UTC. Участники могут создавать открытые зачёты на дистанцию по бегу, велоспорту и плаванию. Это заявленные результаты. Для официальных рекордов действует отдельная процедура проверки. Местные клубы и их зачёты остаются в своей базе.

До первого успешного запроса с токеном устройства у подключения есть 24 часа на активацию. Если ответ при обмене потерялся, неиспользованное разрешение истечёт автоматически. Получение кода, его подтверждение и обмен ограничены отдельно. За общим прокси без выделенного входа у клиентов общий лимит на один адрес прокси. При отключении сервера дневник может прочитать список собственных отправок через локальный `GET /api/v1/community/published` и поставить отзыв в очередь. Это история отправки, актуальность зачёта подтверждает сервер.

Для отката кода на прежнее приложение сохраните в нём полный набор миграций до текущей версии БД. После перехода на `0049` остановите прежние процессы. Для отката на версию без проверки членства отключите общий сервер. Понижение схемы при наличии закрытых клубов заблокировано. Не понижайте схему для отката приложения с сохранением результатов.

### Клубы и групповые тренировки

В «Сообществе» есть общая сеть и раздел одного сервера. Группы подготовки на 2–6 человек, клубы дневника, лента и личные награды хранятся на сервере дневника. У них свои приглашения и аудитория. Привязка общего профиля для них не требуется.

Миграция `0049` сохраняет действующие клубы открытыми. Организатор выбирает доступ при создании. В открытый клуб можно вступить сразу. Клуб по заявке виден в каталоге, организатор принимает или отклоняет конкретную заявку. Скрытый клуб доступен по одноразовому коду организатора. В базе хранится хеш, код передаётся в теле запроса. Он действует семь дней до первого вступления, замены или отзыва. Проверка кода показывает только название и идентификатор клуба. Подтверждение вступления погашает код под блокировкой клуба.

Челленджи закрытого клуба доступны только его участникам. Выход или исключение организатором снимают участие в этих челленджах и отзывают результаты с защитой от повторной отправки. В открытом клубе выход сохраняет участие в открытых челленджах.

В миграции `0046` участие в соревновании и членство в клубе разделены. Владелец открытого клуба автоматически становится его участником. Только он задаёт встречи и их вместимость, отменяет будущие встречи, видит список записавшихся и отмечает посещение после старта. Записаться и отменить запись можно до начала. Операции с местами выполняются под блокировкой клуба. Любой вступивший видит места встреч, включая прошлые. Выход удаляет записи на тренировки, посещения и клубное согласие. Владелец не может выйти из своего клуба.

По умолчанию оба согласия на сводную статистику выключены. Клубный зачёт объединяет вклады этого участника в челленджах клуба и виден членам. Общий рейтинг по видам спорта учитывает только результаты открытых клубов и виден участникам сообщества. В каждой аудитории учитывается одно совпадение по профилю, виду спорта и отпечатку. При конфликте дистанций такой результат пропускается. Личные значки за 5 км бега, 100 км велосипеда и 1 км плавания присуждаются по накопленной сумме, значок встречи — по отмеченному посещению. Итоги пересчитываются при чтении. Отзыв видимости сохраняется в очереди до доставки. Пока сервер его не подтвердил, прежняя публикация может быть видна. Отзыв вклада из одного челленджа сохраняет его в других, куда спортсмен отправил его отдельно.

### Сегменты и судейство

Миграция `0047` добавляет сегменты и заявки. Миграция `0048` ограничивает срок активации новых устройств. В общей очереди поле `kind` разделяет дистанции, заявки и отключение видимости. Судьи назначаются оператором по UUID аккаунта через `COMMUNITY_REVIEWERS`. Только судья на самом сервере может создать сегмент, увидеть очередь и принять решение о чужой заявке. Токен дневника этих прав не даёт. Интерфейс поиска берёт до 50 последних доступных записей с GPS для выбранного вида спорта, до 100 000 отсчётов на запись.

1. Судья задаёт направленную линию для бега или велосипеда от 200 м до 50 км из 2–500 точек с расстоянием между соседними точками от 0,5 м до 2 км и разнесёнными минимум на 40 м концами. Дневник ищет самое быстрое полное прохождение и учитывает остановки. Участки, пересекающие приватную зону или её защитную полосу в 60 м, исключаются.
2. Спортсмен отдельно разрешает передать фрагмент GPS с относительным временем в миллисекундах, день UTC, категорию, отпечаток и сведения для сверки. При повторе дневник заново сверяет хеш, источники и зоны. Заявка не содержит абсолютного времени, пульса или пути вне фрагмента. Сам маршрут и день могут раскрывать местоположение. Избегайте личных данных в пояснениях.
3. Хаб сам измеряет время и проверяет направление, порядок прохождения, близость к линии, пропуски и скорость. Хаб принимает до 24 000 точек. Одинаковый активный трек нельзя подать второй раз на тот же участок. Подмену происхождения файла по GPS исключить невозможно. Судья должен независимо сверить спортсмена, дату, категорию и время, например с протоколом организатора или исходной записью устройства. При недостаточных подтверждениях заявку отклоняют. Автоматического утверждения нет.
4. Учитывается лучшее подтверждённое время каждого спортсмена. При равенстве место общее. Есть общий и личный рекорд, KOM и QOM. Снятие утверждённого результата требует явного пересмотра и причины. Сервер сверяет ожидаемый статус под блокировкой. После решения или отзыва трек и основание удаляются. Для нерешённых заявок срок доступа составляет 30 дней, фоновая задача очищает просроченные данные. Резервные копии требуют отдельного срока хранения у оператора.

[Запуск сервера](README.md#как-запустить-отдельный-сервер-сообщества) и [контракт API](../../ARCHITECTURE.md#clubs-and-records). Комплект Caddy ограничивает тело запроса сообщества до 8 МиБ и заменяет адрес клиента, переданный в заголовке. Доверие заголовку включается только у выделенного сервера. Внутренний API не открывайте наружу. При ином прокси ограничивайте частоту запросов на нём. Проверка конфигурации без запуска доступна через `./scripts/check-community.sh`.

## База знаний тренера

API проверяет схему и кэширует двуязычные JSON из `knowledge/cards/`.
При сборке Docker эти файлы попадают в wheel через maturin. Без каталога
исходников API читает данные из установленного пакета. После ревью нужна
новая сборка и перезапуск. В публичном каталоге поле `sources` сохраняет
ссылки, а `references` содержит PMID, DOI и год выпуска.

Встроенный тренер и MCP используют общий поиск `search_knowledge`.
Для `get_methodology_guide` по-прежнему нужны `read:plan` и действующая
связь тренера с атлетом. Фильтры `topic`, `discipline` и `level` ограничивают
выдачу в `methodology.science_cards` до трёх подходящих карточек. Уровень
ограничен стажем в плане. Без плана и явного уровня предполагается новичок.
Приоритет имеет явно заданная дисциплина. Если её нет, тема мультиспорта
или ключевые слова о триатлоне в вопросе имеют приоритет перед
ближайшими занятиями плана. Встроенный тренер
может также учесть недавние активности владельца, слова последнего вопроса
и параметры плана. Уверенность оценивает редактор. Практику элиты отмечают
как `practice_school` и `emerging` только для продвинутых и элиты.

Команда `python3 scripts/fetch_evidence.py --months 3` (или `--months 12`
для первичного сбора) собирает кандидатов для
[ручной проверки](../../knowledge/inbox/README.md) с дедупликацией уже
добавленных и ранее просмотренных PMID/DOI через `knowledge/inbox/state/seen.json`.
Готовый ежемесячный read-only workflow лежит в `knowledge/inbox/evidence-digest.yml`
(1-е число месяца, окно 3 месяца, выгрузка только в артефакт). Работающий API не
обращается к научным сервисам, не читает черновики и не публикует карточки автоматически.
