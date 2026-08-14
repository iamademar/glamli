"""Experiment plan endpoints (master §5.4, plan 08).

``POST /api/experiment-plans`` runs the Experiment Planner agent over a real dataset
(grounded in its confirmed domain spec), validates the proposed plan against the real
schema and the approved model registry, and persists a new version. The plan is
non-binding until the participant confirms it.

``POST /api/experiment-plans/{id}/confirm`` marks a persisted plan confirmed — the one
signal the Run-stage workflow gate reads (``_block_run``).

Mirrors the problem-specifications endpoint's validation and error mapping.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.llm import LLMNotConfigured
from app.api.deps import get_current_user
from app.db.session import get_session
from app.models.dataset import Dataset
from app.models.user import User
from app.schemas.experiment_plans import (
    EvaluationUpdateRequest,
    ExperimentPlanRequest,
    ExperimentPlanResponse,
    MetricOption,
    MetricUpdateRequest,
    ModelOption,
    ModelUpdateRequest,
    PreprocessingOption,
    PreprocessingUpdateRequest,
)
from app.services import (
    authz,
    domain_spec_service,
    experiment_plan_service,
    weka_mcp,
)

router = APIRouter(prefix="/api/experiment-plans", tags=["agents"])


@router.post("", response_model=ExperimentPlanResponse)
async def create_experiment_plan(
    body: ExperimentPlanRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ExperimentPlanResponse:
    study_session = await authz.require_owned_session(session, user, body.study_session_id)
    dataset = await authz.require_owned_dataset(session, user, body.dataset_id)
    if dataset.status != "ready":
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"dataset is not ready (status: {dataset.status})",
        )

    # The planner needs a confirmed problem framing (task type + target). Without one,
    # there is nothing to plan an experiment for.
    spec = await domain_spec_service.get_latest(session, dataset.id)
    if spec is None or spec.task_type is None or spec.target_column is None:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="confirm the problem framing (task type and target) before planning",
        )

    # Churn guard: if the dataset already has an unconfirmed plan (a prior proposal or a
    # user's preprocessing edit), reuse it rather than running the LLM and stacking a new
    # version on every Setup (re)mount. Only propose when there is no plan, or the latest
    # is already confirmed (then a fresh proposal is a genuine new draft).
    existing = await experiment_plan_service.get_latest(session, dataset.id)
    if existing is not None and not existing.confirmed:
        return ExperimentPlanResponse(**experiment_plan_service.to_response(existing))

    try:
        plan = await experiment_plan_service.propose_plan(
            session,
            dataset=dataset,
            study_session_id=body.study_session_id,
            task_type=spec.task_type,
            target_column=spec.target_column,
            task_attempt_id=body.task_attempt_id,
            participant_code=study_session.participant_code,
            business_question=body.business_question,
            stage=body.stage or "setup",
        )
        row = await experiment_plan_service.save_plan(
            session,
            dataset=dataset,
            study_session_id=body.study_session_id,
            plan=plan,
        )
    except LLMNotConfigured as exc:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, detail="assistant model not configured"
        ) from exc
    except weka_mcp.WekaMcpError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    except experiment_plan_service.ExperimentPlanError as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"the assistant could not plan this experiment: {exc}",
        ) from exc
    except experiment_plan_service.InvalidPlan as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"the proposed plan was not valid: {exc}",
        ) from exc

    return ExperimentPlanResponse(**experiment_plan_service.to_response(row))


@router.get("/preprocessing-options", response_model=list[PreprocessingOption])
async def get_preprocessing_options(
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[PreprocessingOption]:
    """The runnable preprocessing steps a user may choose from in the Setup edit modal.

    Every option is a step the executor can actually apply; ``available`` reflects
    whether WEKA currently reports its underlying filter. A WEKA read failure degrades
    gracefully (all steps returned, marked available) rather than erroring the modal."""
    options = await experiment_plan_service.preprocessing_options()
    return [PreprocessingOption(**o) for o in options]


@router.get("/model-options", response_model=list[ModelOption])
async def get_model_options(
    taskType: str,
    planId: str | None = None,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[ModelOption]:
    """The candidate models a user may choose from in the Setup model editor.

    The approved set differs by task type (a linear model is logistic vs. linear
    regression, the tree is J48 vs. M5P), so the caller passes the plan's ``taskType``.
    With a ``planId`` (must be the caller's own plan — 404 otherwise), the few
    dataset-conditional models the plan's dataset cannot run come back
    ``available=False`` with a participant-facing ``unavailableReason``; without one,
    every option is available (the registry is a closed set validated against WEKA at
    startup). An unknown task type yields an empty list (the modal shows "no options")
    rather than an error."""
    dataset = None
    target_column = None
    if planId is not None:
        plan_row = await authz.require_owned_plan(session, user, planId)
        dataset = await session.get(Dataset, plan_row.dataset_id)
        target_column = plan_row.target_column
    options = experiment_plan_service.model_options(
        taskType, dataset=dataset, target_column=target_column
    )
    return [ModelOption(**o) for o in options]


@router.get("/metric-options", response_model=list[MetricOption])
async def get_metric_options(
    taskType: str,
    planId: str | None = None,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> list[MetricOption]:
    """The metrics a user may choose from in the Setup metric editor.

    The approved set differs by task type (classification vs regression), so the caller
    passes the plan's ``taskType``. With a ``planId`` (must be the caller's own plan —
    404 otherwise), the metric the planner originally chose as primary comes back
    ``is_primary_recommended=True`` so the editor can pin its "Recommended" pill; without
    one, no option is flagged. An unknown task type yields an empty list (the modal shows
    "no options") rather than an error."""
    recommended_primary_metric = None
    if planId is not None:
        plan_row = await authz.require_owned_plan(session, user, planId)
        recommended_primary_metric = (
            plan_row.recommended_primary_metric
            if plan_row.recommended_primary_metric is not None
            else plan_row.primary_metric
        )
    options = experiment_plan_service.metric_options(
        taskType, recommended_primary_metric=recommended_primary_metric
    )
    return [MetricOption(**o) for o in options]


@router.get("/latest", response_model=ExperimentPlanResponse)
async def get_latest_experiment_plan(
    datasetId: str,
    preferLatest: bool = False,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ExperimentPlanResponse:
    """The latest experiment plan for a dataset, without depending on transient client state.

    Two consumers with different needs:

    * **Run** (default, ``preferLatest=False``) resolves which plan to *execute*, so it must
      prefer the latest *confirmed* plan — a fresh unconfirmed proposal/edit must not shadow
      the confirmed plan Run runs. Falls back to latest-any so a never-confirmed proposal
      still resolves.
    * **Setup** (``preferLatest=True``) renders/edits the plan, so it wants the true latest
      version (confirmed or not) — otherwise a just-saved unconfirmed edit reverts to an older
      confirmed version on refresh. Run is unaffected (it never passes this flag), and it
      cannot execute an unconfirmed plan regardless: ``_block_run`` and ``POST /model-runs``
      both re-check ``confirmed`` server-side.

    ``confirmed`` on the response tells the client which case it is. 404 if none."""
    await authz.require_owned_dataset(session, user, datasetId)
    if preferLatest:
        row = await experiment_plan_service.get_latest(session, datasetId)
    else:
        row = await experiment_plan_service.get_latest_confirmed(session, datasetId)
        if row is None:
            row = await experiment_plan_service.get_latest(session, datasetId)
    if row is None:
        raise HTTPException(
            status.HTTP_404_NOT_FOUND, detail="no experiment plan for this dataset"
        )
    return ExperimentPlanResponse(**experiment_plan_service.to_response(row))


@router.post("/{plan_id}/confirm", response_model=ExperimentPlanResponse)
async def confirm_experiment_plan(
    plan_id: str,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ExperimentPlanResponse:
    await authz.require_owned_plan(session, user, plan_id)
    try:
        row = await experiment_plan_service.confirm_plan(session, plan_id=plan_id)
    except experiment_plan_service.InvalidPlan as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"this plan can no longer be confirmed: {exc}",
        ) from exc
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="experiment plan not found")
    return ExperimentPlanResponse(**experiment_plan_service.to_response(row))


@router.put("/{plan_id}/models", response_model=ExperimentPlanResponse)
async def update_plan_models(
    plan_id: str,
    body: ModelUpdateRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ExperimentPlanResponse:
    """Save the user's edited candidate models as a new (unconfirmed) plan version.

    The model counterpart to ``PUT /{plan_id}/preprocessing``: editing supersedes the
    source plan with a fresh version the user must re-confirm before Run unlocks. The
    ``baseline`` model is always kept server-side. A model id not approved for the plan's
    task type is rejected (422). 404 if the plan does not exist."""
    await authz.require_owned_plan(session, user, plan_id)
    try:
        row = await experiment_plan_service.revise_models(
            session, plan_id=plan_id, candidate_model_ids=body.candidate_model_ids
        )
    except experiment_plan_service.InvalidPlan as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"the edited plan was not valid: {exc}",
        ) from exc
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="experiment plan not found")
    return ExperimentPlanResponse(**experiment_plan_service.to_response(row))


@router.put("/{plan_id}/evaluation", response_model=ExperimentPlanResponse)
async def update_plan_evaluation(
    plan_id: str,
    body: EvaluationUpdateRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ExperimentPlanResponse:
    """Save the user's edited evaluation method + parameters as a new (unconfirmed)
    plan version.

    The evaluation counterpart to ``PUT /{plan_id}/preprocessing`` and
    ``PUT /{plan_id}/models``: editing supersedes the source plan with a fresh version
    the user must re-confirm before Run unlocks. An unsupported method, or an invalid
    fold count / train percent, is rejected (422). 404 if the plan does not exist."""
    await authz.require_owned_plan(session, user, plan_id)
    try:
        row = await experiment_plan_service.revise_evaluation(
            session,
            plan_id=plan_id,
            evaluation_method=body.evaluation_method,
            cv_folds=body.cv_folds,
            split_seed=body.split_seed,
            split_train_percent=body.split_train_percent,
            split_preserve_order=body.split_preserve_order,
        )
    except experiment_plan_service.InvalidPlan as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"the edited plan was not valid: {exc}",
        ) from exc
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="experiment plan not found")
    return ExperimentPlanResponse(**experiment_plan_service.to_response(row))


@router.put("/{plan_id}/metrics", response_model=ExperimentPlanResponse)
async def update_plan_metrics(
    plan_id: str,
    body: MetricUpdateRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ExperimentPlanResponse:
    """Save the user's edited primary + secondary metrics as a new (unconfirmed) plan
    version.

    The metric counterpart to ``PUT /{plan_id}/evaluation`` and ``PUT /{plan_id}/models``:
    editing supersedes the source plan with a fresh version the user must re-confirm
    before Run unlocks. The primary metric determines the winning model. An off-task
    primary metric is rejected (422); off-task/duplicate secondaries are dropped
    server-side. 404 if the plan does not exist."""
    await authz.require_owned_plan(session, user, plan_id)
    try:
        row = await experiment_plan_service.revise_metrics(
            session,
            plan_id=plan_id,
            primary_metric=body.primary_metric,
            secondary_metrics=body.secondary_metrics,
        )
    except experiment_plan_service.InvalidPlan as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"the edited plan was not valid: {exc}",
        ) from exc
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="experiment plan not found")
    return ExperimentPlanResponse(**experiment_plan_service.to_response(row))


@router.put("/{plan_id}/preprocessing", response_model=ExperimentPlanResponse)
async def update_plan_preprocessing(
    plan_id: str,
    body: PreprocessingUpdateRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ExperimentPlanResponse:
    """Save the user's edited preprocessing steps as a new (unconfirmed) plan version.

    Editing supersedes the source plan with a fresh version the user must re-confirm
    before Run unlocks. An off-list step id is rejected (422), matching how model/metric
    edits are validated. 404 if the plan does not exist."""
    await authz.require_owned_plan(session, user, plan_id)
    try:
        row = await experiment_plan_service.revise_preprocessing(
            session, plan_id=plan_id, preprocessing_steps=body.preprocessing_steps
        )
    except experiment_plan_service.InvalidPlan as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"the edited plan was not valid: {exc}",
        ) from exc
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="experiment plan not found")
    return ExperimentPlanResponse(**experiment_plan_service.to_response(row))
