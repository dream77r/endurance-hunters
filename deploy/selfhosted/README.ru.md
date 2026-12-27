# Шаблоны самостоятельного запуска (Self-Hosted)

Готовые Docker-образы можно публиковать автоматически с помощью шаблона [`containers.workflow.yml.example`](./containers.workflow.yml.example) (скопируйте его в `.github/workflows/containers.yml` с правами `workflow`) при публикации тега `v*` или ручном запуске:

- `ghcr.io/dream77r/endurance-hunters-api`
- `ghcr.io/dream77r/endurance-hunters-web`

## Доступные шаблоны

| Платформа | Файл | Как использовать |
|---|---|---|
| Docker Compose (GHCR) | `docker-compose.ghcr.yml` | Запуск без сборки, переменные берутся из `.env` на основе `.env.example` |
| CasaOS | `casaos/docker-compose.yml` | Установка через CasaOS App Store -> Custom Install -> Import Compose |
| Runtipi | `runtipi/config.json`, `runtipi/docker-compose.yml` | Готовый пакет для пользовательского каталога Runtipi |
| Coolify | `coolify/docker-compose.yml` | Вставить в Docker Compose сервис Coolify; пароли и домен генерируются автоматически |

## Базовая безопасность

- Самостоятельные сборки по умолчанию отдают `noindex, nofollow`, чтобы личный дневник не попадал в поисковики.
- Обязательно задайте надёжные случайные значения для `POSTGRES_PASSWORD` и `SECRET_KEY`.
- Для входа по passkey (WebAuthn) вне `localhost` требуется HTTPS через внешний реверс-прокси.
