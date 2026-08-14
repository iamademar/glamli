"""Task Framing proposal cache persistence (see app/models/task_framing_proposal.py).

Deterministic, NO LLM itself: stores whatever `ProblemSpecification` the Task
Framing agent last validated for a dataset. Unlike `domain_spec_service`, `save`
upserts a single row per `dataset_id` in place rather than inserting a new
version — the agent's recommendation is a frozen, one-per-dataset artifact, not
an audited decision history (mirrors `dataset_familiarity_service` exactly).
"""

from __future__ import annotations

from glamli_contracts import ProblemSpecification
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import ids
from app.models.dataset import Dataset
from app.models.task_framing_proposal import TaskFramingProposal
from app.schemas.domain import normalize_leakage_reason


async def get_latest(
    session: AsyncSession, dataset_id: str
) -> TaskFramingProposal | None:
    return await session.scalar(
        select(TaskFramingProposal).where(TaskFramingProposal.dataset_id == dataset_id)
    )


async def save(
    session: AsyncSession,
    *,
    dataset: Dataset,
    study_session_id: str,
    spec: ProblemSpecification,
) -> TaskFramingProposal:
    """Upsert the cached proposal for ``dataset`` with the agent's validated
    ``spec`` — updates the existing row or inserts one; one row per dataset,
    never a new version."""
    existing = await get_latest(session, dataset.id)
    reasons = [r.model_dump() for r in spec.possible_leakage_reasons]
    if existing is not None:
        existing.study_session_id = study_session_id
        existing.business_goal = spec.business_goal
        existing.task_type = spec.task_type
        existing.target_column = spec.target_column
        existing.prediction_unit = spec.prediction_unit
        existing.positive_class = spec.positive_class
        existing.success_priority = spec.success_priority
        existing.possible_leakage_columns = spec.possible_leakage_columns
        existing.possible_leakage_reasons = reasons
        existing.assumptions = spec.assumptions
        existing.clarification_required = spec.clarification_required
        existing.clarification_question = spec.clarification_question
        row = existing
    else:
        row = TaskFramingProposal(
            id=ids.new_task_framing_proposal_id(),
            dataset_id=dataset.id,
            study_session_id=study_session_id,
            business_goal=spec.business_goal,
            task_type=spec.task_type,
            target_column=spec.target_column,
            prediction_unit=spec.prediction_unit,
            positive_class=spec.positive_class,
            success_priority=spec.success_priority,
            possible_leakage_columns=spec.possible_leakage_columns,
            possible_leakage_reasons=reasons,
            assumptions=spec.assumptions,
            clarification_required=spec.clarification_required,
            clarification_question=spec.clarification_question,
        )
        session.add(row)

    await session.commit()
    await session.refresh(row)
    return row


def to_response(row: TaskFramingProposal) -> dict:
    """Project a cached proposal into the ProblemSpecificationResponse field shape."""
    return {
        "business_goal": row.business_goal,
        "task_type": row.task_type,
        "target_column": row.target_column,
        "prediction_unit": row.prediction_unit,
        "positive_class": row.positive_class,
        "success_priority": row.success_priority,
        "possible_leakage_columns": row.possible_leakage_columns or [],
        "possible_leakage_reasons": [
            normalize_leakage_reason(r) for r in (row.possible_leakage_reasons or [])
        ],
        "assumptions": row.assumptions or [],
        "clarification_required": row.clarification_required,
        "clarification_question": row.clarification_question,
    }
