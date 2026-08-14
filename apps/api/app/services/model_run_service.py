"""Model-run persistence + Postgres-backed job claiming (plan 09, master §14).

Deterministic, NO LLM. Two audiences use this:

* the API (``app/api/model_runs.py``) — create a queued run (idempotent), read its
  status, request cancellation;
* the worker (``app/worker.py``) — claim the next queued run with ``FOR UPDATE SKIP
  LOCKED`` so two workers never take the same job, heartbeat while it runs, persist
  progress, and finalise it with a ModelReport (or a failure).

Job claiming is a single ``SELECT … FOR UPDATE SKIP LOCKED LIMIT 1`` inside one
transaction: the row is locked, stamped ``claimed_at``/``heartbeat_at``/``timeout_at``,
and committed. A run whose worker dies keeps its lock only until the transaction ends,
so ``reclaim_stale_runs`` (run at worker startup and periodically) re-queues any
claimed-but-non-terminal run whose heartbeat has lapsed — that is the worker-restart
safety property (master §14). No Redis/Celery.

All timestamps use the DB clock (``func.now()``) so liveness comparisons are immune to
per-process clock skew.
"""

from __future__ import annotations

import logging
from datetime import timedelta
from typing import cast

from glamli_contracts import FeatureAttention, ModelCard
from glamli_contracts import ModelReport as ModelReportContract
from pydantic import ValidationError
from sqlalchemy import CursorResult, func, select, text, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core import ids
from app.models.agent_outputs import ChatMessage
from app.models.domain import DomainSpecification
from app.models.experiment_plan import ExperimentPlan as ExperimentPlanRow
from app.models.model_run import (
    INITIAL_STATUS,
    TERMINAL_STATUSES,
    CandidateResult,
    ModelReport,
    ModelRun,
)
from app.models.study import StudySession
from app.services import domain_spec_service, model_card_service
from app.services.run_timing import NullTimings, RunTimings

logger = logging.getLogger("glamli.model_run_service")

# The Run-stage (Stage 4) welcome, seeded as a persisted ``chat_messages`` row the
# first time a run is created for a session so it lives in the thread (re-hydrated by
# GET /api/chat-messages) instead of being re-streamed by the front end on every visit
# — same design as the Upload and Domain welcomes (study_service.UPLOAD_WELCOME_TEXT,
# column_descriptions_service.DOMAIN_WELCOME_LEAD). This text previously lived only in
# the web client's STATIC_INTROS[4] (apps/web/src/features/assistant/stageIntros.ts),
# which was removed when this became the source of truth. The wording describes what the
# Run page actually shows — the RUN_STEPS checklist while training, then the single-page
# review and its "Test it Out!" button (apps/web/src/features/run/RunStage.tsx,
# RunResults.tsx) — so revisit it whenever that page's shape changes.
RUN_WELCOME_TEXT = (
    "Training in progress. This usually takes 1–2 minutes. The checklist on this page "
    "ticks off each step as it happens, from preparing the data to picking the best "
    "model.\n\n"
    "When it's done, you'll see a short review of your trained model, plus a "
    "**Test it Out!** button. Clicking it runs your test rows through the model and "
    "shows its predictions next to your expected values."
)


async def _seed_run_welcome(
    session: AsyncSession,
    *,
    study_session_id: str,
    condition_run_id: str | None,
    task_attempt_id: str | None,
) -> None:
    """Seed the Stage 4 (Run) welcome once per session, mirroring _seed_domain_welcome.

    Persists ``RUN_WELCOME_TEXT`` as a ``kind='welcome'`` chat turn so the greeting lives
    in the thread (loaded back by GET /api/chat-messages) instead of being re-streamed by
    the front end every visit. Uses ``INSERT ... ON CONFLICT DO NOTHING`` against the
    partial unique index ``uq_chat_messages_welcome_per_stage`` so a repeat call — a new
    run for the same session, a StrictMode/retry double POST — is a silent no-op, never an
    IntegrityError that would poison the transaction. ``participant_code`` is looked up
    from the study session to match the Upload/Domain welcome rows."""
    participant_code = await session.scalar(
        select(StudySession.participant_code).where(StudySession.id == study_session_id)
    )
    stmt = (
        pg_insert(ChatMessage)
        .values(
            id=ids.new_chat_message_id(),
            study_session_id=study_session_id,
            condition_run_id=condition_run_id,
            task_attempt_id=task_attempt_id,
            participant_code=participant_code,
            role="assistant",
            stage="run",
            agent_role="run_welcome",
            kind="welcome",
            content=RUN_WELCOME_TEXT,
        )
        # Match the partial unique index uq_chat_messages_welcome_per_stage.
        .on_conflict_do_nothing(
            index_elements=["study_session_id", "stage"],
            index_where=text("kind = 'welcome'"),
        )
    )
    await session.execute(stmt)
    await session.commit()


async def create_run(
    session: AsyncSession,
    *,
    experiment_plan_id: str,
    dataset_id: str,
    study_session_id: str,
    condition_run_id: str | None = None,
    task_attempt_id: str | None = None,
    idempotency_key: str | None = None,
) -> tuple[ModelRun, bool]:
    """Create a queued run, or return the existing one for a repeated idempotency key.

    Returns ``(run, created)``. When ``idempotency_key`` is given and a run already
    exists for ``(study_session_id, idempotency_key)``, that run is returned with
    ``created=False`` — a duplicate POST never starts a second experiment (master §14).
    """
    if idempotency_key is not None:
        existing = await session.scalar(
            select(ModelRun).where(
                ModelRun.study_session_id == study_session_id,
                ModelRun.idempotency_key == idempotency_key,
            )
        )
        if existing is not None:
            return existing, False

    run = ModelRun(
        id=ids.new_model_run_id(),
        experiment_plan_id=experiment_plan_id,
        dataset_id=dataset_id,
        study_session_id=study_session_id,
        condition_run_id=condition_run_id,
        task_attempt_id=task_attempt_id,
        status=INITIAL_STATUS,
        stage=INITIAL_STATUS,
        idempotency_key=idempotency_key,
    )
    session.add(run)
    await session.commit()
    await session.refresh(run)
    # Seed the Run-stage welcome as a persisted thread turn on first run creation, so
    # it survives refresh and re-hydrates on /run entry — the same way the Upload and
    # Domain welcomes are seeded backend-side. Idempotent (partial unique index), so a
    # later run for the same session, or a duplicate POST, does not add a second row.
    await _seed_run_welcome(
        session,
        study_session_id=study_session_id,
        condition_run_id=condition_run_id,
        task_attempt_id=task_attempt_id,
    )
    return run, True


async def get_run(session: AsyncSession, run_id: str) -> ModelRun | None:
    return await session.get(ModelRun, run_id)


async def get_report(session: AsyncSession, run_id: str) -> ModelReport | None:
    """The persisted ModelReport row for a run (None until it completes)."""
    return await session.scalar(
        select(ModelReport).where(ModelReport.model_run_id == run_id)
    )


async def get_candidates(session: AsyncSession, run_id: str) -> list[CandidateResult]:
    result = await session.scalars(
        select(CandidateResult)
        .where(CandidateResult.model_run_id == run_id)
        .order_by(CandidateResult.rank.asc().nulls_last())
    )
    return list(result)


def _report_contract(report: ModelReport, candidates: list[CandidateResult]) -> ModelReportContract:
    """Project the persisted ModelReport row + candidate rows to the shared contract
    the Model Card service reads (the same evidence, regardless of which candidate's
    card is being built)."""
    return ModelReportContract(
        selected_model_id=report.selected_model_id,
        selected_model_label=report.selected_model_label,
        primary_metric_name=report.primary_metric_name,
        primary_metric_value=report.primary_metric_value,
        baseline_metric_value=report.baseline_metric_value,
        candidate_results=[
            {
                "model_id": c.model_id,
                "model_label": c.model_label,
                "primary_metric_value": c.primary_metric_value or 0.0,
                "secondary_metrics": c.secondary_metrics or {},
                "cv_variation": c.cv_variation,
                "residual_points": c.residual_points,
            }
            for c in candidates
        ],
        confusion_matrix=report.confusion_matrix,
        class_distribution=report.class_distribution,
        residual_summary=report.residual_summary,
        feature_ranking=report.feature_ranking,
        learning_curve=report.learning_curve,
        feature_attention=report.feature_attention,
        diagnostics=report.diagnostics,
        limitations=report.limitations or [],
        warnings=report.warnings or [],
    )


async def _build_and_cache_card(
    session: AsyncSession,
    *,
    run: ModelRun,
    candidate: CandidateResult,
    report_contract: ModelReportContract,
    plan: ExperimentPlanRow,
    domain: DomainSpecification | None,
) -> ModelCard:
    """Build one candidate's card and persist it on the row (no commit boundary
    assumptions beyond this call — the caller decides when to commit)."""
    card = await model_card_service.build_model_card(
        session,
        candidate=candidate,
        report=report_contract,
        plan=plan,
        domain=domain,
        study_session_id=run.study_session_id,
        model_run_id=run.id,
    )
    candidate.model_card = card.model_dump(mode="json")
    return card


async def get_or_build_model_card(
    session: AsyncSession, *, run: ModelRun, candidate_id: str
) -> ModelCard | None:
    """Return the cached ModelCard for one candidate, building + persisting it on
    first request.

    None if the candidate/run isn't in a state a card can be built for (run not
    completed, or candidate not found / belongs to a different run). The underlying
    facts (report, candidate metrics, plan, domain spec) are immutable once a run
    completes, so the card is generated once and reused on every later request —
    never regenerated, to avoid redundant LLM cost/latency and any risk of two opens
    showing subtly different prose for the same candidate. In the normal path the
    worker has already pre-built every candidate's card right after the run
    completed (see ``prebuild_model_cards``), so this usually just reads the cache;
    it still builds on demand as a fallback (e.g. a card that failed to pre-build).
    """
    if run.status != "completed":
        return None
    candidate = await session.get(CandidateResult, candidate_id)
    if candidate is None or candidate.model_run_id != run.id:
        return None
    if candidate.model_card is not None and "verdict" in candidate.model_card:
        return ModelCard.model_validate(candidate.model_card)
    # else: fall through and rebuild — either never cached, or cached under the
    # pre-redesign shape (no "verdict" key), which the current ModelCard contract
    # can no longer validate. Pre-production research software; regenerating is
    # simpler and safer than migrating old cached JSON blobs in place.

    report = await get_report(session, run.id)
    plan = await session.get(ExperimentPlanRow, run.experiment_plan_id)
    if report is None or plan is None:
        return None
    domain = await domain_spec_service.get_latest(session, run.dataset_id)
    report_contract = _report_contract(report, await get_candidates(session, run.id))

    card = await _build_and_cache_card(
        session, run=run, candidate=candidate, report_contract=report_contract,
        plan=plan, domain=domain,
    )
    await session.commit()
    return card


async def prebuild_model_cards(
    session: AsyncSession, run: ModelRun, *, timings: RunTimings | None = None
) -> None:
    """Build + cache every candidate's model card right after a run completes.

    Called by the worker immediately after ``complete_run`` so the leaderboard's
    info-chip modal is instant on first click instead of waiting on a live LLM call.
    Best-effort per candidate: one candidate's card failing to generate (LLM outage,
    validation error) must not affect the others or fail the run, which has already
    been marked completed by the time this runs. Skips any candidate that already
    has a cached card (defensive; none should on a fresh completion) and any failed
    candidate (nothing to narrate — the leaderboard's modal shows its training error
    instead, never fetching a card for it).

    ``timings`` (optional) records per-candidate wall-clock for the worker's diagnostic
    log — this loop is sequential and LLM-bound, so it is the usual reason the worker
    stays busy long after the run reports completed.
    """
    timer = timings if timings is not None else NullTimings()
    report = await get_report(session, run.id)
    plan = await session.get(ExperimentPlanRow, run.experiment_plan_id)
    if report is None or plan is None:
        return
    domain = await domain_spec_service.get_latest(session, run.dataset_id)
    candidates = await get_candidates(session, run.id)
    report_contract = _report_contract(report, candidates)

    for candidate in candidates:
        if candidate.failed or candidate.model_card is not None:
            continue
        try:
            with timer.phase(f"model_card:{candidate.model_id}"):
                await _build_and_cache_card(
                    session, run=run, candidate=candidate, report_contract=report_contract,
                    plan=plan, domain=domain,
                )
                await session.commit()
        except Exception:
            await session.rollback()
            logger.exception(
                "model card pre-build failed for candidate %s (run %s)",
                candidate.id, run.id,
            )


async def latest_run(
    session: AsyncSession, *, study_session_id: str, dataset_id: str
) -> ModelRun | None:
    """The most-recent run for this session+dataset in ANY status, or None.

    Deliberately unfiltered, unlike :func:`latest_completed_run_id` just below, and
    differing from it on two axes: any status rather than completed-with-a-report, and
    the row rather than its id. The chat assistant needs the run the participant is
    actually looking at — so it can say "it is still training" or "it failed" as readily
    as it reports a finished result — and needs ``status``/``stage``/``error_code`` off
    that row to say which.
    """
    return await session.scalar(
        select(ModelRun)
        .where(
            ModelRun.study_session_id == study_session_id,
            ModelRun.dataset_id == dataset_id,
        )
        .order_by(ModelRun.created_at.desc())
        .limit(1)
    )


async def latest_completed_run_id(
    session: AsyncSession, *, study_session_id: str, dataset_id: str
) -> str | None:
    """The most-recent completed run (with a report) for this session+dataset, or None.

    The id — not just its existence — is what lets a client that lost its local state
    (a new tab, or reopening the project after visiting another one) find its finished
    run again and re-read it, instead of re-POSTing a run to rediscover it.
    """
    return await session.scalar(
        select(ModelRun.id)
        .where(
            ModelRun.study_session_id == study_session_id,
            ModelRun.dataset_id == dataset_id,
            ModelRun.status == "completed",
            ModelRun.model_report_id.is_not(None),
        )
        .order_by(ModelRun.created_at.desc())
        .limit(1)
    )


async def has_completed_run(
    session: AsyncSession, *, study_session_id: str, dataset_id: str
) -> bool:
    """True if a completed run with a report exists for this session+dataset.

    This is the artefact the workflow gate reads to unlock Predict (master §5.1); a
    run that failed or was cancelled does not count.
    """
    run_id = await latest_completed_run_id(
        session, study_session_id=study_session_id, dataset_id=dataset_id
    )
    return run_id is not None


async def claim_next_run(session: AsyncSession) -> ModelRun | None:
    """Atomically claim the oldest queued run, or None if the queue is empty.

    ``FOR UPDATE SKIP LOCKED`` means a row another worker is already claiming is
    skipped rather than blocked on, so N workers pull N distinct jobs. The claim stamps
    liveness columns and commits inside this call.
    """
    run = await session.scalar(
        select(ModelRun)
        .where(ModelRun.status == INITIAL_STATUS, ModelRun.claimed_at.is_(None))
        .order_by(ModelRun.created_at.asc())
        .limit(1)
        .with_for_update(skip_locked=True)
    )
    if run is None:
        return None

    timeout = timedelta(seconds=settings.worker_run_timeout_seconds)
    run.claimed_at = func.now()
    run.heartbeat_at = func.now()
    run.timeout_at = func.now() + timeout
    run.status = "validating"
    run.stage = "validating"
    await session.commit()
    await session.refresh(run)
    return run


async def set_progress(
    session: AsyncSession, run_id: str, *, status: str, stage: str
) -> None:
    """Persist a named-state transition + refresh the heartbeat (worker → SSE path)."""
    await session.execute(
        update(ModelRun)
        .where(ModelRun.id == run_id)
        .values(status=status, stage=stage, heartbeat_at=func.now())
    )
    await session.commit()


async def heartbeat(session: AsyncSession, run_id: str) -> None:
    await session.execute(
        update(ModelRun).where(ModelRun.id == run_id).values(heartbeat_at=func.now())
    )
    await session.commit()


async def is_cancelled(session: AsyncSession, run_id: str) -> bool:
    """Whether a cancel was requested for this run (polled by the executor)."""
    status = await session.scalar(select(ModelRun.status).where(ModelRun.id == run_id))
    return status == "cancelled"


async def request_cancel(session: AsyncSession, run_id: str) -> ModelRun | None:
    """Mark a run cancelled if it is not already terminal; the worker observes it.

    Returns the run (updated, or unchanged if already terminal), or None if unknown.
    """
    run = await session.get(ModelRun, run_id)
    if run is None:
        return None
    if run.status not in TERMINAL_STATUSES:
        run.status = "cancelled"
        run.stage = "cancelled"
        await session.commit()
        await session.refresh(run)
    return run


def _add_candidate_rows(session: AsyncSession, run_id: str, candidates: list) -> None:
    """Stage one ``CandidateResult`` row per executor accumulator (no commit).

    Shared by ``complete_run`` (success) and ``fail_run`` (NO_MODEL failure) so a run's
    candidate rows have the same shape whichever path persisted them — every candidate,
    including failures, is written so a poor/failed model is never hidden (master §5.5).
    """
    for candidate in candidates:
        session.add(
            CandidateResult(
                id=ids.new_candidate_result_id(),
                model_run_id=run_id,
                model_id=candidate.model_id,
                model_label=candidate.label,
                weka_class=candidate.weka_class,
                weka_model_name=candidate.weka_model_name,
                primary_metric_value=candidate.primary_value,
                secondary_metrics=candidate.secondary or None,
                raw_evaluation=candidate.evaluation,
                residual_summary=getattr(candidate, "residual_summary", None),
                cv_variation=getattr(candidate, "cv_variation", None),
                residual_points=getattr(candidate, "residual_points", None),
                rank=candidate.rank,
                is_selected=candidate.is_selected_flag,
                is_baseline=candidate.is_baseline,
                failed=candidate.failed,
                error=candidate.error,
            )
        )


async def complete_run(
    session: AsyncSession,
    run: ModelRun,
    *,
    report: ModelReportContract,
    candidates: list,
) -> ModelRun:
    """Persist the report + candidate rows and mark the run completed.

    ``candidates`` are the executor's per-candidate accumulators (``_Candidate``),
    including failures — every one is written so a poor/failed model is never hidden
    (master §5.5).
    """
    report_row = ModelReport(
        id=ids.new_model_report_id(),
        model_run_id=run.id,
        selected_model_id=report.selected_model_id,
        selected_model_label=report.selected_model_label,
        primary_metric_name=report.primary_metric_name,
        primary_metric_value=report.primary_metric_value,
        baseline_metric_value=report.baseline_metric_value,
        confusion_matrix=report.confusion_matrix,
        class_distribution=report.class_distribution,
        residual_summary=report.residual_summary,
        feature_ranking=report.feature_ranking,
        learning_curve=report.learning_curve,
        feature_attention=(
            report.feature_attention.model_dump(by_alias=True)
            if report.feature_attention
            else None
        ),
        diagnostics=report.diagnostics,
        limitations=report.limitations,
        warnings=report.warnings,
    )
    session.add(report_row)

    _add_candidate_rows(session, run.id, candidates)

    run.status = "completed"
    run.stage = "completed"
    run.model_report_id = report_row.id
    run.heartbeat_at = func.now()
    await session.commit()
    await session.refresh(run)
    return run


async def fail_run(
    session: AsyncSession,
    run: ModelRun,
    *,
    error_code: str,
    error_message: str,
    candidates: list | None = None,
) -> ModelRun:
    """Mark a run failed with a machine-readable code (Recovery agent reads it).

    ``candidates`` are the executor's per-candidate accumulators when the failure is a
    whole-pipeline ``NO_MODEL`` (no report was produced). When given, their rows are
    persisted in the same transaction as the status flip so the UI can show WHY each
    model was unusable — mirroring the success path's candidate rows.
    """
    run.status = "failed"
    run.stage = "failed"
    run.error_code = error_code
    run.error_message = error_message[:1000]
    run.heartbeat_at = func.now()
    if candidates:
        _add_candidate_rows(session, run.id, candidates)
    await session.commit()
    await session.refresh(run)
    return run


def _attention_wire(blob: dict | None) -> dict | None:
    """Normalize a stored feature_attention blob to the camelCase wire shape.

    Rows completed before the camel-alias dump hold snake_case keys; newer rows hold
    camelCase. Validating through the contract accepts both (populate_by_name) and
    leaves class-label dict keys (``rates``/``baseRates`` — user data) untouched."""
    if not blob:
        return None
    try:
        return FeatureAttention.model_validate(blob).model_dump(by_alias=True)
    except ValidationError:
        return None  # unrecognizable blob → frontend falls back to plain FeatureBars


async def to_response(session: AsyncSession, run: ModelRun) -> dict:
    """Project a run (+ its report/candidates when complete) into the wire shape."""
    report_data = None
    candidate_data: list[dict] = []
    if run.status == "completed" and run.model_report_id is not None:
        report = await get_report(session, run.id)
        if report is not None:
            report_data = {
                "selected_model_id": report.selected_model_id,
                "selected_model_label": report.selected_model_label,
                "primary_metric_name": report.primary_metric_name,
                "primary_metric_value": report.primary_metric_value,
                "baseline_metric_value": report.baseline_metric_value,
                "confusion_matrix": report.confusion_matrix,
                "class_distribution": report.class_distribution,
                "residual_summary": report.residual_summary,
                "feature_ranking": report.feature_ranking,
                "learning_curve": report.learning_curve,
                "feature_attention": _attention_wire(report.feature_attention),
                "diagnostics": report.diagnostics,
                "limitations": report.limitations or [],
                "warnings": report.warnings or [],
            }
    # Candidate rows exist on both completed runs and NO_MODEL failures — surface them for
    # both so the Run page can explain a failure per-model, not just show a bare message.
    if run.status in ("completed", "failed"):
        candidate_data = [
            {
                "id": c.id,
                "model_id": c.model_id,
                "model_label": c.model_label,
                "primary_metric_value": c.primary_metric_value,
                "secondary_metrics": c.secondary_metrics or {},
                "cv_variation": c.cv_variation,
                "rank": c.rank,
                "is_selected": c.is_selected,
                "is_baseline": c.is_baseline,
                "failed": c.failed,
                "error": c.error,
            }
            for c in await get_candidates(session, run.id)
        ]
    return {
        "id": run.id,
        "experiment_plan_id": run.experiment_plan_id,
        "dataset_id": run.dataset_id,
        "study_session_id": run.study_session_id,
        "status": run.status,
        "stage": run.stage,
        "error_code": run.error_code,
        "error_message": run.error_message,
        "report": report_data,
        "candidates": candidate_data,
    }


async def reclaim_stale_runs(session: AsyncSession) -> int:
    """Re-queue claimed, non-terminal runs whose heartbeat has lapsed.

    Run at worker startup and periodically. A run whose worker crashed mid-flight is
    stuck ``claimed`` with a stale ``heartbeat_at``; this returns it to ``queued`` so it
    can be picked up again (master §14 restart safety). Returns the number reclaimed.
    """
    stale_after = timedelta(seconds=settings.worker_run_timeout_seconds)
    result = await session.execute(
        update(ModelRun)
        .where(
            ModelRun.claimed_at.is_not(None),
            ModelRun.status.not_in(tuple(TERMINAL_STATUSES)),
            ModelRun.heartbeat_at < func.now() - stale_after,
        )
        .values(
            status=INITIAL_STATUS,
            stage=INITIAL_STATUS,
            claimed_at=None,
            heartbeat_at=None,
            timeout_at=None,
        )
        .execution_options(synchronize_session=False)
    )
    await session.commit()
    return cast("CursorResult", result).rowcount or 0
