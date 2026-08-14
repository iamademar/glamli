"""Model-run endpoints (plan 09, master §8 Stage 4, §13, §14).

``POST /api/model-runs`` creates a queued run for a *confirmed* experiment plan; the
separate worker (``app/worker.py``) executes it. ``GET /api/model-runs/{id}`` is the
refresh-survival read path. ``GET /api/model-runs/{id}/events`` streams named-state
transitions over Server-Sent Events (the first SSE endpoint in the codebase).
``POST /api/model-runs/{id}/cancel`` requests cancellation.

The API never touches WEKA — it only creates/reads rows and streams DB state. Training
happens off the request in the worker (master §14: no model training inside the HTTP
request).
"""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.llm import LLMNotConfigured
from app.api.deps import get_current_user
from app.db.engine import SessionLocal
from app.db.session import get_session
from app.models.model_run import TERMINAL_STATUSES
from app.models.user import User
from app.schemas.model_runs import (
    AttentionRowsResponse,
    ModelCardResponse,
    ModelRunRequest,
    ModelRunResponse,
)
from app.services import authz, dataset_service, model_run_service, weka_mcp
from app.services.model_card_service import ModelCardError

router = APIRouter(prefix="/api/model-runs", tags=["run"])

#: How often the SSE stream polls the run row for a state change.
_SSE_POLL_SECONDS = 1.0


@router.post("", response_model=ModelRunResponse, status_code=status.HTTP_201_CREATED)
async def create_model_run(
    body: ModelRunRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ModelRunResponse:
    await authz.require_owned_session(session, user, body.study_session_id)
    plan_row = await authz.require_owned_plan(session, user, body.experiment_plan_id)
    if not plan_row.confirmed:
        # A run cannot begin without a validated, confirmed plan (master §5.1, §5.5).
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail="the experiment plan must be confirmed before it can be run",
        )

    if body.dataset_id:
        await authz.require_owned_dataset(session, user, body.dataset_id)
    dataset_id = body.dataset_id or plan_row.dataset_id
    run, _created = await model_run_service.create_run(
        session,
        experiment_plan_id=plan_row.id,
        dataset_id=dataset_id,
        study_session_id=body.study_session_id,
        idempotency_key=body.idempotency_key,
    )
    return ModelRunResponse(**await model_run_service.to_response(session, run))


@router.get("/{run_id}", response_model=ModelRunResponse)
async def get_model_run(
    run_id: str,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ModelRunResponse:
    run = await authz.require_owned_run(session, user, run_id)
    return ModelRunResponse(**await model_run_service.to_response(session, run))


@router.get(
    "/{run_id}/candidates/{candidate_id}/model-card",
    response_model=ModelCardResponse,
)
async def get_candidate_model_card(
    run_id: str,
    candidate_id: str,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ModelCardResponse:
    """A per-candidate model card: 8 grounded answers about that trained model.

    Generated once and cached on the candidate row (the underlying facts are
    immutable once the run completes); a repeat request returns the same card.
    """
    run = await authz.require_owned_run(session, user, run_id)
    try:
        card = await model_run_service.get_or_build_model_card(
            session, run=run, candidate_id=candidate_id
        )
    except LLMNotConfigured as exc:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, detail="model card generation is not configured"
        ) from exc
    except ModelCardError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    if card is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, detail="model card not available for this candidate"
        )
    return ModelCardResponse(**card.model_dump())


@router.get("/{run_id}/attention-rows", response_model=AttentionRowsResponse)
async def get_attention_rows(
    run_id: str,
    attribute: str = Query(...),
    lo: float | None = Query(None),
    hi: float | None = Query(None),
    value: str | None = Query(None),
    sample: int = Query(40, ge=1, le=200),
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> AttentionRowsResponse:
    """Example rows behind one Run page §05 "attention" bin.

    The bin predicate is either a numeric ``lo``/``hi`` range or a nominal ``value`` on
    ``attribute`` — exactly one. Resolves the run's dataset (ownership-checked) and asks
    WEKA for a sample of matching rows; the attribute is validated against the dataset
    schema (422 for an unknown one)."""
    if (lo is None) != (hi is None):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, detail="'lo' and 'hi' must be given together"
        )
    numeric = lo is not None and hi is not None
    if numeric == (value is not None):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="give either 'lo'+'hi' (numeric) or 'value' (nominal), not both",
        )
    if lo is not None and hi is not None and hi <= lo:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, detail="'hi' must be greater than 'lo'"
        )

    run = await authz.require_owned_run(session, user, run_id)
    dataset = await authz.require_owned_dataset(session, user, run.dataset_id)
    if dataset.status != "ready":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"dataset is not ready (status: {dataset.status})",
        )
    try:
        payload = await dataset_service.attention_rows(
            dataset, attribute=attribute, lo=lo, hi=hi, value=value, sample=sample
        )
    except dataset_service.UnknownAttribute as exc:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail=str(exc)) from exc
    except weka_mcp.WekaMcpError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    return AttentionRowsResponse(
        attribute=payload["attribute"],
        class_attribute=payload["classAttribute"],
        matched=payload["matched"],
        sampled=payload["sampled"],
        rows=payload["rows"],
    )


@router.post(
    "/{run_id}/retry",
    response_model=ModelRunResponse,
    status_code=status.HTTP_201_CREATED,
)
async def retry_model_run(
    run_id: str,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ModelRunResponse:
    """Queue a fresh run for a *failed* run's plan, without re-doing Setup.

    The failed row is preserved (its error_code, recovery_attempts, and tool_calls are the
    audit trail); this creates a new queued run against the same plan/dataset/session. The
    idempotency key ``retry_{run_id}`` makes a duplicate POST (double-click, refresh)
    return the same new run, and because a failed retry has its own id, retrying *it*
    yields a distinct ``retry_{new_id}`` — retries chain instead of colliding.
    """
    failed = await authz.require_owned_run(session, user, run_id)
    if failed.status != "failed":
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail="only a failed run can be retried"
        )
    plan_row = await authz.require_owned_plan(session, user, failed.experiment_plan_id)
    if not plan_row.confirmed:
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail="the experiment plan is no longer confirmed",
        )
    run, _created = await model_run_service.create_run(
        session,
        experiment_plan_id=failed.experiment_plan_id,
        dataset_id=failed.dataset_id,
        study_session_id=failed.study_session_id,
        condition_run_id=failed.condition_run_id,
        task_attempt_id=failed.task_attempt_id,
        idempotency_key=f"retry_{run_id}",
    )
    return ModelRunResponse(**await model_run_service.to_response(session, run))


@router.post("/{run_id}/cancel", response_model=ModelRunResponse)
async def cancel_model_run(
    run_id: str,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ModelRunResponse:
    await authz.require_owned_run(session, user, run_id)
    run = await model_run_service.request_cancel(session, run_id)
    if run is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="model run not found")
    return ModelRunResponse(**await model_run_service.to_response(session, run))


def _sse(event: str, data: dict) -> str:
    """Format one SSE frame: an event name + a JSON data payload."""
    return f"event: {event}\ndata: {json.dumps(data)}\n\n"


async def _event_stream(run_id: str, request: Request) -> AsyncIterator[str]:
    """Yield an SSE frame on each named-state change until the run is terminal.

    Emits the current state immediately on connect so a refreshed page re-syncs at
    once (refresh survival), then polls the run row. Uses a fresh short DB session per
    poll rather than holding one open for the whole stream. Stops if the client
    disconnects. The final frame carries the full run (report/candidates when
    completed) so the client needs no extra fetch.
    """
    last_status: str | None = None
    while True:
        if await request.is_disconnected():
            return
        async with SessionLocal() as session:
            run = await model_run_service.get_run(session, run_id)
            if run is None:
                yield _sse("error", {"detail": "model run not found"})
                return
            if run.status != last_status:
                last_status = run.status
                # Project through the wire schema (by_alias) so SSE frames are camelCase,
                # identical to GET — otherwise the raw to_response dict emits snake_case
                # and the frontend reads undefined for e.g. report.primaryMetricValue.
                payload = ModelRunResponse(
                    **await model_run_service.to_response(session, run)
                ).model_dump(by_alias=True, mode="json")
                terminal = run.status in TERMINAL_STATUSES
            else:
                terminal = run.status in TERMINAL_STATUSES
                payload = None
        if payload is not None:
            yield _sse("state", payload)
        if terminal:
            return
        await asyncio.sleep(_SSE_POLL_SECONDS)


@router.get("/{run_id}/events")
async def stream_model_run_events(
    run_id: str,
    request: Request,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> StreamingResponse:
    # Auth + ownership up front so a bad/foreign id is a 404, not a silent empty
    # stream. EventSource sends the session cookie same-origin, so cookie auth
    # works here where a bearer header could not. The stream itself keeps using
    # short-lived SessionLocal sessions per poll (access was authorized here).
    await authz.require_owned_run(session, user, run_id)
    return StreamingResponse(
        _event_stream(run_id, request),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",  # disable proxy buffering so frames flush live
        },
    )
