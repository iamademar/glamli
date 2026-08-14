# workers/model-runner

The background worker that runs WEKA experiments (master §14, plan 09).

It does **not** run training inside the HTTP request. Instead:

1. FastAPI creates a `model_runs` row with status `queued`.
2. This worker claims the job with `SELECT … FOR UPDATE SKIP LOCKED`.
3. It calls the WEKA MCP tools deterministically (`weka_transform`, `weka_train`,
   `weka_evaluate`, `weka_diag_*`), writing progress as it goes.
4. It selects a model and persists a validated `ModelReport`.
5. FastAPI streams progress to React over SSE.

The worker shares the FastAPI image (`apps/api/Dockerfile`) and is started with
`python -m app.worker`. Start with one worker, one or two concurrent runs;
Redis/Celery are not required for the first study (master §14).
