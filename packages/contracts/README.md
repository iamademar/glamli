# @glamli/contracts

The shared contract seam between the backend, the agent layer, and the frontend.

## Two contracts live here

1. **Agent output schemas** (`python/glamli_contracts/`) — the Pydantic models
   from master §5 (`ProblemSpecification`, `DataFinding`, `ExperimentPlan`,
   `ModelReport` + `CandidateResult`, `UserExplanation`, `RecoveryDecision`,
   `ExpertiseAssessment`, `RubricItemScore` + `SatisfactionAssessment`) and the
   LangGraph `GLAMLIState` (master §6). `apps/api` depends on this package and
   validates every agent hand-off against it before persisting or showing it.

2. **HTTP API types** (`api.d.ts`) — generated from FastAPI's OpenAPI document so
   the frontend consumes the exact request/response shapes the backend serves.

## Regenerating `api.d.ts`

`api.d.ts` is generated from a running API. With the backend up
(`uvicorn app.main:app` in `apps/api`, or `docker compose --profile app up api`):

```bash
npm run gen          # in packages/contracts — writes api.d.ts
npm run gen:check    # asserts the committed api.d.ts matches the live API (CI)
```

`api.d.ts` is committed so the frontend type-checks without a running backend;
CI runs `gen:check` to catch drift.

## Tests

```bash
# from packages/contracts/python (with the venv active)
pytest                 # round-trips every agent model
```
