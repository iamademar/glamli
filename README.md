# GLAMLI

GLAMLI is a guided, LLM-assisted machine-learning research application built for a
dissertation study (COMPX520). A participant uploads a dataset, describes it,
defines a prediction problem, runs a constrained WEKA experiment, interprets the
results through a single assistant, and tests the model — while the system records
research telemetry throughout.

This repository is a monorepo.

## Layout

```text
glamli/
├── bin/
│   ├── setup            Bootstrap the whole local dev environment (idempotent)
│   ├── run               Run api + worker + web together, merged/color-coded logs
│   └── test              Run all test suites (mirrors CI), or a subset
├── apps/
│   ├── web/             React + TypeScript + Vite frontend (production)
│   └── api/             FastAPI application backend (+ LangChain/LangGraph agent layer)
├── workers/
│   └── model-runner/    Background worker that runs WEKA experiments
├── services/
│   ├── weka-mcp/        TypeScript MCP server wrapping the WEKA API (imported)
│   └── weka-api/        Java/Javalin WEKA REST API (imported, WEKA 3.9.6)
├── packages/
│   ├── contracts/       Shared API/agent contracts (OpenAPI + generated TS types)
│   ├── study-events/    Canonical research telemetry event schema (shared)
│   └── test-fixtures/   Fixed dataset summaries and agent-test fixtures
├── docs/                Provenance and supporting docs
└── compose.yaml         Local-first: runs every service together
```

## Quick start (local, compose-first)

Everything runs locally through Docker Compose. The Azure deployment templates
used for the study release are not part of this repository.

```bash
# 1. One-time (or any time you want to resync): builds/starts weka-api, weka-mcp,
#    and postgres via Docker Compose, installs npm workspaces, creates the
#    apps/api Python venv, copies .env files, and runs DB migrations.
bin/setup

# 2. Run the app: api (uvicorn --reload), the model-runner worker, and the
#    web dev server together in one terminal, with merged/color-coded logs.
#    Ctrl+C stops all three.
bin/run

# 3. Run the test suites (ruff/mypy/pytest for the API, the shared packages,
#    weka-mcp build+smoke, and the web build/vitest/eslint) — mirrors CI.
bin/test
```

`bin/test` also accepts a subset — e.g. `bin/test api` or `bin/test web weka-mcp` —
and `--skip-lint` to run just the tests. See each script's header comment for details.

## Provenance

`services/weka-api` (Javalin, WEKA 3.9.6) and `services/weka-mcp` (48 MCP tools)
were imported from a standalone repository; see
[`docs/weka-service-provenance.md`](docs/weka-service-provenance.md).

## License

GPL-2.0-or-later. See [`LICENSE`](LICENSE).

This project builds on [Weka](https://www.cs.waikato.ac.nz/ml/weka/) (University
of Waikato), which is GPL-2.0-or-later. No Weka source is vendored here — it is
resolved from Maven Central as `nz.ac.waikato.cms.weka:weka-dev:3.9.6` — but
`services/weka-api` bundles it into a shaded uber jar at build time, and the
Docker image ships that jar. Artifacts built from this repository therefore
contain GPL'd Weka. See the provenance document above for the full reasoning.

This is dissertation research software (COMPX520), released for reference and
reproducibility rather than as a maintained product.
