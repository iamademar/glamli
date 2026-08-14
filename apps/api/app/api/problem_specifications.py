"""Problem specification endpoint (master §5.2, plan 07).

``POST /api/problem-specifications`` runs the Task Framing agent over a real dataset and
returns its proposed :class:`glamli_contracts.ProblemSpecification` — task type, target,
identifiers, possible leakage, and the goal in business language. The proposal is
non-binding: the final target and task type remain user-confirmed (persisted via
``PUT /api/datasets/{id}/domain-specification``).

Mirrors the Explore questions endpoint's validation and error mapping.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.llm import LLMNotConfigured
from app.api.deps import get_current_user
from app.db.session import get_session
from app.models.user import User
from app.schemas.domain import (
    LeakageReasonIO,
    ProblemSpecificationRequest,
    ProblemSpecificationResponse,
)
from app.services import authz, task_framing_service, weka_mcp

router = APIRouter(prefix="/api/problem-specifications", tags=["agents"])


@router.post("", response_model=ProblemSpecificationResponse)
async def create_problem_specification(
    body: ProblemSpecificationRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ProblemSpecificationResponse:
    study_session = await authz.require_owned_session(session, user, body.study_session_id)

    dataset = await authz.require_owned_dataset(session, user, body.dataset_id)
    if dataset.status != "ready":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"dataset is not ready (status: {dataset.status})",
        )

    try:
        spec = await task_framing_service.propose_specification(
            session,
            dataset=dataset,
            study_session_id=body.study_session_id,
            task_attempt_id=body.task_attempt_id,
            participant_code=study_session.participant_code,
            business_question=body.business_question,
            stage=body.stage or "domain",
        )
    except LLMNotConfigured as exc:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, detail="assistant model not configured"
        ) from exc
    except weka_mcp.WekaMcpError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    except task_framing_service.TaskFramingError as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"the assistant could not frame this dataset: {exc}",
        ) from exc

    return ProblemSpecificationResponse(
        business_goal=spec.business_goal,
        task_type=spec.task_type,
        target_column=spec.target_column,
        prediction_unit=spec.prediction_unit,
        positive_class=spec.positive_class,
        success_priority=spec.success_priority,
        possible_leakage_columns=spec.possible_leakage_columns,
        possible_leakage_reasons=[
            LeakageReasonIO(
                column=r.column,
                grounded=r.grounded,
                groundedSource=r.grounded_source,
                theorized=r.theorized,
            )
            for r in spec.possible_leakage_reasons
        ],
        assumptions=spec.assumptions,
        clarification_required=spec.clarification_required,
        clarification_question=spec.clarification_question,
    )
