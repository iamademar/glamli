# GLAMLI API

FastAPI application backend. This README covers local development for the
foundation increment (plans 01 + 03): study sessions, telemetry, and the workflow
state machine. No LLM or WEKA is required to run any of this.

## Local setup

The shared packages `glamli-study-events` and `glamli-contracts` (under
`../../packages`) are path dependencies, so install them editable first.

```bash
# from apps/api/
python3 -m venv .venv
.venv/bin/python -m pip install --upgrade pip
.venv/bin/python -m pip install -e ../../packages/study-events/python \
                                  -e ../../packages/contracts/python
.venv/bin/python -m pip install -e ".[dev]"   # the API + dev tools
```

## Database

The compose Postgres is published on host port **5433** (5432 is often taken by a
host-installed Postgres). Inside the compose network it is still `postgres:5432`.

```bash
# from the repo root
docker compose up -d postgres
export DATABASE_URL="postgresql+asyncpg://glamli:glamli_dev@127.0.0.1:5433/glamli"
```

## Migrations

Migrations are explicit (never auto-run on app startup).

```bash
# from apps/api/, with DATABASE_URL set and the venv active
alembic upgrade head
# to add a migration after changing models:
alembic revision --autogenerate -m "what changed"
```

## Run

```bash
# from apps/api/
uvicorn app.main:app --reload --port 8000
curl localhost:8000/health
```

Start an anonymous session and create a project (there are no accounts; the
HttpOnly session cookie carries auth):

```bash
curl -c /tmp/glamli.jar -X POST localhost:8000/api/auth/anonymous \
  -H 'Content-Type: application/json' \
  -d '{"mlExpertise":"beginner"}'
curl -b /tmp/glamli.jar -X POST localhost:8000/api/projects \
  -H 'Content-Type: application/json' -d '{"name":"First project"}'
```

## Tests

```bash
# from apps/api/, Postgres up and TEST_DATABASE_URL set (defaults to :5433)
export TEST_DATABASE_URL="postgresql+asyncpg://glamli:glamli_dev@127.0.0.1:5433/glamli"
pytest -q          # 41 tests
ruff check app tests
mypy app
```

## What's here (plan 03)

- `app/db/` — async engine, session DI, declarative base with stable naming.
- `app/models/` — users + auth sessions, projects, participants, study sessions,
  condition runs, task attempts, ui_events, version manifests.
- `app/core/` — password hashing, prefixed ids, single clock.
- `app/workflow/` — deterministic stage state machine (master §5.1).
- `app/services/` — auth, ownership checks, study lifecycle, idempotent telemetry insert.
- `app/api/` — health, auth, projects, study-sessions, condition-runs, tasks,
  events, workflow.
- `app/alembic/` — async migration env + the `study core` migration.

The agent layer (plan 04), dataset/experiment/prediction slices (05–10), and the
generated `packages/contracts/api.d.ts` for the frontend come in later increments.
