# Project Guidelines

Monorepo for the "Processo Seletivo Inteligente" (IFB) system. NestJS backend, Next.js admin-web and candidate-app, Postgres. See `README.md` and `docs/architecture.md` for the full picture.

## Environment & Docker

- **`.env` is the single source of truth** for all runtime configuration. `docker-compose.yaml` loads it via `env_file: .env` for `postgres`, `backend`, and `pgadmin`; the frontends read `NEXT_PUBLIC_API_URL` / `BACKEND_SERVICE_URL` from it. Never hardcode IPs, ports, or secrets in source — put them in `.env` and mirror new keys in `.env.sample`.
- **JWT secrets must match.** `JWT_SECRET_TO_SIGN` (signs tokens, `auth.module.ts`) and `SECRET_OR_KEY` (validates tokens, `jwt.strategy.ts`) must be **identical** in `.env`. If they diverge, every authenticated request returns `401`. See `apps/backend/README.md`.
- **Local-build vs prod-pull split:**
  - Local dev: `docker compose up --build` builds images from the `Dockerfile` (targets `backend`, `admin-web`, `candidate-app`).
  - Production: `docker compose -f docker-compose.yaml -f docker-compose.prod.yaml pull && docker compose -f docker-compose.yaml -f docker-compose.prod.yaml up -d` pulls pre-built GHCR images. `docker-compose.prod.yaml` uses `build: !reset null` to strip the `build:` section — do not attach build flags to GHCR images.
- **Production deploys from `db/extra-schemas` via CI.** `.github/workflows/docker-publish.yml` on that branch is the only publisher of the `:latest` GHCR images and the only deployer: it backs up the DB, applies migrations, then recreates `backend`/`admin-web`/`candidate-app` behind a health gate. To ship a change, push to that branch — do not patch the VPS by hand.
- **Schema changes are additive migrations, never edits.** A change means a new `database/NN_*.sql` with an unused number (next is `27`; `10_` and `23_` are each already shared by two files, and ordering is lexical, not numeric). A file already recorded in `public.schema_migrations` never runs again and its stored checksum is not re-checked — editing an applied file is silently ignored. CI applies pending files at deploy step 5/8; `npm run db:*` (`scripts/apply-sql.sh`) is the manual path. **Never** run `docker compose down -v`: that deletes the `postgres-data` volume.

## Build & Test (Docker)

Use Docker for building and testing locally:

```bash
docker compose up --build          # build + run all services
docker compose up -d --build backend   # rebuild just the backend
docker compose down                 # stop
```

- Backend: `http://localhost:5005` · Admin: `http://localhost:3000` · Candidate PWA: `http://localhost:3001`
- Dev seed login: `admin@teste.com` / `admin123` (not `admin@ifb.edu.br`).
- After changing `.env`, restart the affected service: `docker compose up -d --build <service>`.