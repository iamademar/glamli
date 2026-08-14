"""Prediction endpoint (master §8 Stage 5, plan 10).

``POST /api/predictions`` scores one participant-entered case against the selected
model of a *completed* run — or another candidate from its leaderboard, named by
``modelId`` — applies the same preprocessing used for training (baked into the
model), and returns the verified result with its class distribution. The model is
resolved server-side; the client can only name a candidate by its semantic ``modelId``,
never a raw WEKA model.

The plain-language Results-Explainer narrative is **not** in that response. It is a
multi-second LLM call, and awaiting it inline made participants wait on Azure OpenAI to
see a prediction WEKA had already computed in microseconds. So the POST returns with
``explanation: null``, a background task writes the narrative onto the same row, and the
client re-reads it from ``GET /api/predictions/{id}``.

Mirrors the experiment-plan endpoint's scoping and error mapping: 404 for a missing
session/dataset, 409 when no completed run exists to predict against, 422 for invalid
inputs, 502 for a WEKA/assistant failure (whose enriched error the Recovery agent can
consume).
"""

from __future__ import annotations

import asyncio
import logging

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.db.engine import SessionLocal
from app.db.session import get_session
from app.models.user import User
from app.schemas.predictions import PredictionRequest, PredictionResponse
from app.services import (
    authz,
    model_run_service,
    prediction_service,
    weka_mcp,
)

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/predictions", tags=["predict"])

#: WEKA error codes that mean "the submitted input was invalid" (the participant can
#: fix it) rather than a WEKA/transport outage — mapped to 422, not 502, so the client
#: shows the friendly message and does not retry.
_INPUT_ERROR_CODES: frozenset[str] = frozenset({"BAD_REQUEST", "PREDICTION_FAILED"})


#: Keeps a strong reference to each in-flight explanation task. asyncio only holds a *weak*
#: reference to a bare create_task, so without this the GC is free to cancel it mid-flight.
_explaining: set[asyncio.Task] = set()


async def _explain_in_background(
    prediction_id: str, task_attempt_id: str | None, participant_code: str | None
) -> None:
    """Generate the Results-Explainer narrative after the response has been sent.

    Opens its OWN session: ``get_session``'s request-scoped one is closed the moment the
    response goes out, so reusing it here would fail. Mirrors the worker's
    ``async with SessionLocal()`` idiom (app/worker.py:154).

    Never raises. The explanation is enrichment — the prediction is already committed and
    returned — so a failure must not surface anywhere it could take the prediction down
    with it. ``generate_explanation`` already swallows LLM/validation errors and records
    them in ``agent_runs`` telemetry; this guard is for the session/DB layer around it.
    """
    try:
        async with SessionLocal() as session:
            await prediction_service.generate_explanation(
                session,
                prediction_id=prediction_id,
                task_attempt_id=task_attempt_id,
                participant_code=participant_code,
            )
    except Exception:
        logger.exception("background explanation failed for prediction %s", prediction_id)


def _spawn_explanation(
    prediction_id: str, task_attempt_id: str | None, participant_code: str | None
) -> None:
    """Detach the Explainer from the request.

    Deliberately ``asyncio.create_task`` and NOT FastAPI's ``BackgroundTasks``: a
    BackgroundTask runs *within* the request-response cycle (Starlette awaits it before the
    connection is released), so a slow LLM would still hold the participant's request open —
    exactly the bug we are fixing. ``create_task`` truly detaches, so the response goes out
    immediately and the narrative lands on the row whenever it is ready. Same fire-and-forget
    idiom as the WEKA warm-up ping (app/api/weka_warmup.py:49-52).
    """
    task = asyncio.create_task(
        _explain_in_background(prediction_id, task_attempt_id, participant_code)
    )
    _explaining.add(task)
    task.add_done_callback(_explaining.discard)


@router.post("", response_model=PredictionResponse)
async def create_prediction(
    body: PredictionRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> PredictionResponse:
    study_session = await authz.require_owned_session(session, user, body.study_session_id)

    dataset = await authz.require_owned_dataset(session, user, body.dataset_id)

    # Predict only against a completed run (the same artefact that unlocks the Predict
    # stage). Without one there is no model to score with.
    if not await model_run_service.has_completed_run(
        session, study_session_id=body.study_session_id, dataset_id=body.dataset_id
    ):
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail="train a model before predicting",
        )

    try:
        row = await prediction_service.create_prediction(
            session,
            dataset=dataset,
            study_session_id=body.study_session_id,
            model_run_id=body.model_run_id,
            inputs=body.inputs,
            target_column=body.target_column,
            model_id=body.model_id,
        )
    except prediction_service.PredictionError as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=str(exc),
        ) from exc
    except weka_mcp.WekaMcpError as exc:
        # Distinguish a *bad input* (a value out of a nominal domain, a wrong type — the
        # participant can fix it) from a genuine WEKA/transport outage. A recoverable
        # input error is a 422 so the client shows the friendly message and does NOT
        # retry; only a real gateway failure is a 502 (which clients may retry).
        detail = exc.user_message or str(exc)
        if exc.recoverable or exc.error_code in _INPUT_ERROR_CODES:
            raise HTTPException(
                status.HTTP_422_UNPROCESSABLE_CONTENT, detail=detail
            ) from exc
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail=detail) from exc

    # The prediction is committed. Detach the (slow, multi-second) Explainer so the
    # participant sees their verified result now instead of waiting on Azure OpenAI; the
    # client re-reads the row via the GET below once the narrative lands.
    _spawn_explanation(row.id, body.task_attempt_id, study_session.participant_code)

    return PredictionResponse(**prediction_service.to_response(row))


@router.get("/{prediction_id}", response_model=PredictionResponse)
async def get_prediction(
    prediction_id: str,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> PredictionResponse:
    """Re-read one prediction — the client polls this for the explanation.

    ``POST /api/predictions`` returns with ``explanation: null`` and generates the
    narrative in the background, so the client re-reads here until it appears. 404s for a
    prediction owned by someone else, exactly as for a missing one (ids stay
    unenumerable)."""
    row = await authz.require_owned_prediction(session, user, prediction_id)
    return PredictionResponse(**prediction_service.to_response(row))
