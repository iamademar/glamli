"""GLAMLI FastAPI entrypoint.

Wires the study-session, telemetry, and workflow routers (Plan 03) plus the
dataset router (slice 05). The agent layer (Plan 04) adds non-fatal startup checks
here; its participant-facing endpoints arrive with their slices (06+). Boots with
no LLM and no WEKA configured.
"""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.agents.startup import check_model_registry, check_role_allowlists
from app.api import (
    auth,
    chat,
    column_descriptions,
    column_groups,
    condition_runs,
    confidence_probes,
    datasets,
    domain_welcome,
    eda_checklists,
    events,
    experiment_plans,
    explore_column_narratives,
    explore_questions,
    feature_explanations,
    health,
    model_runs,
    predictions,
    problem_specifications,
    projects,
    study_sessions,
    tasks,
    type_questions,
    weka_warmup,
    workflow,
)
from app.config import settings
from app.db.engine import engine

logger = logging.getLogger(__name__)

if settings.applicationinsights_connection_string:
    # Operational monitoring only (master §15) — separate from research
    # telemetry, which is its own Postgres-backed system
    # (app/agents/telemetry.py, app/services/telemetry_service.py). No-op
    # locally/CI, where this setting is unset.
    from azure.monitor.opentelemetry import configure_azure_monitor

    configure_azure_monitor(connection_string=settings.applicationinsights_connection_string)


@asynccontextmanager
async def lifespan(app: FastAPI):
    # Agent-layer startup checks (plan 04 §3). Both are non-fatal: the app must
    # boot with no LLM/WEKA. check_role_allowlists is a pure invariant; the model
    # registry check is skipped (logged) when weka-mcp is unreachable.
    try:
        check_role_allowlists()
        await check_model_registry()
    except Exception:
        logger.warning("agent-layer startup checks raised; continuing", exc_info=True)
    yield
    # Dispose the connection pool cleanly on shutdown.
    await engine.dispose()


app = FastAPI(title="GLAMLI API", version="0.1.0", lifespan=lifespan)

# Local-first CORS; tighten for deployment. Origins come from settings.cors_origins
# (comma-separated) so a per-worktree dev server on a non-default port is allowed.
app.add_middleware(
    CORSMiddleware,
    allow_origins=[o.strip() for o in settings.cors_origins.split(",") if o.strip()],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(health.router)
app.include_router(weka_warmup.router)
app.include_router(auth.router)
app.include_router(projects.router)
app.include_router(study_sessions.router)
app.include_router(condition_runs.router)
app.include_router(tasks.router)
app.include_router(events.router)
app.include_router(workflow.router)
app.include_router(datasets.router)
app.include_router(eda_checklists.router)
app.include_router(chat.router)
app.include_router(chat.history_router)
app.include_router(explore_questions.router)
app.include_router(type_questions.router)
app.include_router(explore_column_narratives.router)
app.include_router(problem_specifications.router)
app.include_router(column_descriptions.router)
app.include_router(domain_welcome.router)
app.include_router(column_groups.router)
app.include_router(experiment_plans.router)
app.include_router(feature_explanations.router)
app.include_router(model_runs.router)
app.include_router(predictions.router)
app.include_router(confidence_probes.router)
