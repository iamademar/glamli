"""Application configuration via pydantic-settings.

All deployment-specific values come from the environment (see .env.example).
Nothing here should hard-code secrets or local filesystem paths that the LLM
could see — those are resolved server-side per request.
"""

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # --- Core ---
    environment: str = "development"
    log_level: str = "INFO"

    # --- Operational monitoring (master §15 "Application Insights: operational
    # monitoring only") — must stay separate from research telemetry, which is
    # its own Postgres-backed system (app/agents/telemetry.py,
    # app/services/telemetry_service.py). Unset locally/CI; Container Apps sets
    # it from Key Vault-independent Bicep output (see infrastructure/modules/
    # app-insights.bicep) — configure_azure_monitor() is only called when this
    # is non-empty (main.py), so it's a no-op everywhere else.
    applicationinsights_connection_string: str | None = None

    # --- Dev server (per-worktree isolation) ---
    # Parallel git worktrees run on distinct ports so several copies of the app can
    # be open at once without colliding. api_port is read by the dev start command
    # (uvicorn --port); cors_origins is the comma-separated allowlist used by the
    # CORS middleware (main.py). Defaults match the single-checkout dev setup.
    api_port: int = 8000
    cors_origins: str = "http://localhost:5173"

    # --- Database ---
    database_url: str = "postgresql+asyncpg://glamli:glamli_dev@localhost:5432/glamli"

    # --- WEKA MCP ---
    weka_mcp_url: str = "http://localhost:3000/mcp"
    weka_mcp_transport: str = "http"  # "http" | "stdio"
    # Per-call HTTP read timeout to weka-mcp. MUST stay BELOW the Azure Container Apps
    # ingress (Envoy) request timeout, which is a FIXED, NON-CONFIGURABLE ~240s: it is not
    # an ARM property on Microsoft.App/containerApps ingress at any API version, and the
    # environment-level premium-ingress knobs do not change it (requestIdleTimeout is an
    # *idle* timeout in minutes, so a long blocking compute that sends no bytes still dies
    # at 240s).
    #
    # This ordering is the whole point. If our budget EXCEEDS the ingress ceiling, Envoy
    # always wins the race and kills the request first — and a gateway 504 arrives as a
    # plain HTTP status, so weka_mcp's raw-status branch raises with error_code=None /
    # recoverable=None / allowed_recoveries=[] and the Recovery agent gets nothing to act
    # on. That inversion (300s here vs 240s there) is exactly what made RandomForest
    # cross-validations surface as "weka-mcp HTTP 504 for tool 'weka_evaluate'" instead of
    # the graceful timeout below. At 230s WE time out first, and weka_mcp raises the
    # enriched WekaMcpError the recovery path is written for.
    #
    # Do NOT raise this above ~235s. A model that genuinely needs longer cannot complete
    # through the gateway at all, and the fix is to make WEKA finish faster (see
    # weka_execution_slots and model_registry.performance_options) — not a bigger budget.
    # Override via WEKA_MCP_TIMEOUT_SECONDS.
    weka_mcp_timeout_seconds: float = 230.0
    # Thread count handed to the WEKA classifiers that accept `-num-slots` (RandomForest,
    # Bagging — see model_registry.performance_options). WEKA defaults to 1, so a 100-tree
    # forest is built single-threaded; weka_evaluate's cross-validation then RE-TRAINS a
    # fresh copy per fold, making a 10-fold CV ~1000 sequential tree builds in one blocking
    # request — the thing that overran the ingress ceiling above.
    #
    # MUST match the weka-api container's cpu allocation
    # (infrastructure/modules/container-app-weka-api.bicep → resources.cpu). More slots than
    # vCPUs makes the JVM oversubscribe its cgroup quota and get CFS-throttled, which is
    # SLOWER than single-threaded. Override via WEKA_EXECUTION_SLOTS.
    weka_execution_slots: int = 2
    # Shared secret attached as X-Internal-Auth on every weka-mcp call (master
    # §10.6); unset in local/compose dev, where weka-mcp's own check is
    # correspondingly skipped (see services/weka-mcp/src/http.ts).
    weka_mcp_shared_secret: str | None = None

    # --- WEKA REST API (direct, for the server-controlled dataset upload) ---
    # FastAPI itself performs the upload (master §10.1 — the LLM never sees the
    # path/bytes), so it POSTs file bytes straight to weka-api's multipart
    # /datasets, then drives get/summary/preview through the MCP allowlist. The
    # api and weka-mcp containers share no volume, so a path-based MCP upload is
    # not possible in compose; this direct call is the upload seam.
    weka_api_url: str = "http://localhost:7070"
    # Reject oversized uploads before reading them into memory. weka-api enforces
    # its own MAX_UPLOAD_MB (100) too; keep this at or below that.
    max_upload_bytes: int = 100 * 1024 * 1024

    # --- Azure OpenAI (or local stand-in) ---
    azure_openai_endpoint: str | None = None
    azure_openai_api_key: str | None = None
    azure_openai_api_version: str = "2024-08-01-preview"
    azure_openai_deployment: str | None = None

    # --- Local OpenAI-compatible stand-in (offline agent development) ---
    # When Azure is not configured, the agent layer can talk to any
    # OpenAI-compatible endpoint (Ollama, vLLM, llama.cpp, LM Studio, …) so agent
    # work — and the test suite — runs without Azure being live (plan 04 §1).
    # Set the base URL (e.g. http://localhost:11434/v1) and a model name; the key
    # is often a throwaway for local servers.
    openai_compatible_base_url: str | None = None
    openai_compatible_api_key: str | None = None
    openai_compatible_model: str | None = None

    # --- LLM call bounds (both backends) ---
    # These MUST be set. LangChain's OpenAI default is a 600s timeout with automatic
    # retries, so an unbounded call can hang a request for many minutes — which is exactly
    # how a throttled Azure deployment turned the Predict stage from "slow" into "stuck".
    # An agent call is now on a background task rather than the participant's critical
    # path, but a stuck call still pins a connection and delays the explanation forever, so
    # it must fail fast and be recorded as failed.
    llm_timeout_seconds: float = 60.0
    # Headroom for a UserExplanation (summary + 2 lists + 3 prose fields). Too low and the
    # structured output truncates and fails validation — which the callers treat as a
    # best-effort miss, so the participant would silently get no narrative.
    llm_max_tokens: int = 1024
    # The Explore column-narratives agent emits three fields per column (grounded,
    # grounded_source, theorized) for *every* column at once, so a wide dataset
    # (e.g. bank-full, ~17 columns) blows past the default cap and the whole
    # structured response fails to parse. Give that one call dedicated headroom.
    llm_max_tokens_column_narratives: int = 4096
    # The Setup feature-explanations agent has the same shape: one multi-sentence
    # ML-treatment explanation (+ label + example) per column in a single call, so a
    # wide dataset truncates at the default cap the same way (LengthFinishReasonError
    # → the route's 422). Same dedicated headroom.
    llm_max_tokens_feature_explanations: int = 4096

    # --- Agent layer (plan 04) ---
    # Frozen per-role prompt versions (the run manifest pins these; master §19).
    # The default keys the prompt loader to app/agents/prompts/<role>/v1.md.
    agent_prompt_version: str = "v1"
    satisfaction_rubric_version: str = "satisfaction-rubric-v1"
    satisfaction_evaluator_prompt_version: str = "satisfaction-evaluator-v1"
    tool_policy_version: str = "weka-policy-v1"

    # --- Auth sessions (HttpOnly cookie) ---
    # The cookie carries an opaque random token; only its sha256 lives in the
    # auth_sessions table. Secure is forced on outside development.
    session_cookie_name: str = "glamli_session"
    session_max_age_seconds: int = 14 * 24 * 60 * 60  # 14 days

    # --- Storage (app/storage/) ---
    # "local" wraps storage_dir as a plain directory (dev/compose/CI); "azure_blob"
    # authenticates via DefaultAzureCredential against azure_storage_account_url
    # (Container App managed identity in Azure — see infrastructure/main.bicep).
    # Same toggle pattern as the Azure-OpenAI-vs-local-stand-in fields below.
    storage_backend: str = "local"  # "local" | "azure_blob"
    storage_dir: str = "./_storage"
    azure_storage_account_url: str | None = None

    # --- Model-run worker (plan 09, master §14) ---
    # The separate model-runner process (`python -m app.worker`). Postgres-backed
    # job claiming — no Redis/Celery. Kept small for the study's expected load.
    worker_poll_interval_seconds: float = 2.0
    worker_max_concurrent_runs: int = 1
    # A claimed run whose owner dies is reclaimed after this many seconds without a
    # heartbeat (worker-restart safety). NOT a wall-clock kill on a live run — nothing wraps
    # executor.run_experiment in asyncio.wait_for, and reclaim_stale_runs only runs while
    # THIS worker is idle (worker.run_once, maxReplicas=1), so a slow-but-alive run is never
    # reclaimed out from under itself. Sized generously against the ~12 sequential WEKA calls
    # a run makes (transform + 4 train + 4 evaluate + diagnostics), each bounded by
    # weka_mcp_timeout_seconds. Override via WORKER_RUN_TIMEOUT_SECONDS.
    worker_run_timeout_seconds: int = 1800
    worker_heartbeat_seconds: float = 10.0

    # --- Study ---
    # Frozen version manifest values (see plan 11 / master §19).
    application_version: str = "glamli-dev"
    prompt_version: str = "glamli-prompts-dev"


settings = Settings()
