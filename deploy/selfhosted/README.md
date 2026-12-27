# Self-Hosted Deployment Templates

Prebuilt container images can be published via the workflow template [`containers.workflow.yml.example`](./containers.workflow.yml.example) (copy it into `.github/workflows/containers.yml` with a token that has `workflow` scope) on release tags (`v*`) and manual workflow runs:

- `ghcr.io/dream77r/endurance-hunters-api`
- `ghcr.io/dream77r/endurance-hunters-web`

## Available templates

| Platform | File | Notes |
|---|---|---|
| Docker Compose (GHCR) | `docker-compose.ghcr.yml` | Zero-build startup using `.env` from `.env.example` |
| CasaOS | `casaos/docker-compose.yml` | Import via CasaOS App Store -> Custom Install -> Import Compose |
| Runtipi | `runtipi/config.json`, `runtipi/docker-compose.yml` | Drop into a custom Runtipi app store repository |
| Coolify | `coolify/docker-compose.yml` | Paste into Coolify Docker Compose service; secrets and FQDN auto-generated |

## Security defaults

- Self-hosted builds keep `noindex, nofollow` enabled by default so personal training logs are not indexed.
- Always set strong random values for `POSTGRES_PASSWORD` and `SECRET_KEY`.
- Put a TLS reverse proxy in front of port `8080` before enabling passkeys (WebAuthn requires HTTPS outside `localhost`).
