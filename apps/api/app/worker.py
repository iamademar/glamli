"""Model-runner worker: `python -m app.worker` (plan 09, master §14).

A separate long-running process (its own compose container, sharing the API image).
It claims queued ``model_runs`` from Postgres with ``FOR UPDATE SKIP LOCKED``, drives
the deterministic executor (``app/services/executor.py``) against live weka-mcp, and
persists progress + the final ModelReport. No Redis/Celery; Postgres is the queue.

Lifecycle each loop:

1. ``reclaim_stale_runs`` — return crashed-mid-flight runs to ``queued`` (restart
   safety). Run once at startup and every loop.
2. ``claim_next_run`` — atomically take one queued run; skip if the queue is empty.
3. execute it, streaming named states to the DB (the SSE endpoint reads them).
4. finalise: completed (+ ModelReport) or failed (+ error code). Cancellation
   requested mid-run surfaces as ``ExecutorError(code="CANCELLED")`` and leaves the
   run ``cancelled``.

Each WEKA tool call the executor makes is recorded as a ``tool_calls`` row correlated
by ``model_run_id`` (master §10.4), giving the admin timeline a full trace of what the
run actually ran — without any LLM in the loop.
"""

from __future__ import annotations

import asyncio
import logging

from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.telemetry import AgentTelemetry, CorrelationContext, now_ms
from app.config import settings
from app.db.engine import SessionLocal
from app.models.dataset import Dataset
from app.models.experiment_plan import ExperimentPlan as ExperimentPlanRow
from app.models.model_run import ModelRun
from app.services import (
    domain_spec_service,
    executor,
    experiment_plan_service,
    model_run_service,
    recovery_service,
    type_override,
    weka_mcp,
)
from app.services.run_timing import RunTimings

logger = logging.getLogger("glamli.worker")

if settings.applicationinsights_connection_string:
    # Operational monitoring only (master §15) — see app/main.py's identical
    # gate for why this must stay separate from research telemetry.
    from azure.monitor.opentelemetry import configure_azure_monitor

    configure_azure_monitor(connection_string=settings.applicationinsights_connection_string)

#: Executor error codes for which an automatic recovery may be attempted. Structural
#: failures (an unapproved model id, an empty plan, a target column that isn't in the
#: dataset — ``TARGET_NOT_FOUND`` — cancellation) are not: retrying them just fails again
#: the same way, so the Recovery agent is not consulted and the run fails directly.
_RECOVERABLE_EXECUTOR_CODES: frozenset[str] = frozenset({"NO_MODEL", "EXECUTION_FAILED"})


def _make_call_tool(session: AsyncSession, telemetry: AgentTelemetry) -> executor.CallTool:
    """A WEKA tool caller that records each call as a telemetry ``tool_calls`` row.

    Wraps the raw ``weka_mcp.call_tool`` (the executor enforces its own registry, so no
    allowlist here) and correlates every call to the run via ``model_run_id``. A failure
    is logged then re-raised so the executor's per-model try/except can record it.
    """

    async def call_tool(name: str, arguments: dict) -> dict:
        started = now_ms()
        try:
            result = await weka_mcp.call_tool(name, arguments)
        except weka_mcp.WekaMcpError as exc:
            await telemetry.record_tool_call(
                agent_run_id=None,
                tool_name=name,
                status="failed",
                arguments=arguments,
                latency_ms=int(now_ms() - started),
                error_code=(str(exc.code) if exc.code is not None else "WekaMcpError"),
            )
            raise
        await telemetry.record_tool_call(
            agent_run_id=None,
            tool_name=name,
            status="succeeded",
            arguments=arguments,
            latency_ms=int(now_ms() - started),
        )
        return result

    return call_tool


async def _attempt_recovery(
    session: AsyncSession,
    run: ModelRun,
    *,
    operation: str,
    exc: executor.ExecutorError,
):
    """Ask the Recovery agent about a recoverable failure; authorise a retry if allowed.

    Returns the recorded ``recovery_attempts`` row (a pending retry the caller should
    execute, its ``succeeded`` stamped once it resolves) or ``None`` (the caller fails
    the run). Returns None when the failure is non-recoverable, the hard limits are
    exhausted (``recovery_service.may_retry``), the agent chose not to retry, or the
    agent itself errored — a diagnosis failure must never mask the original error. Every
    consulted decision is persisted as the durable audit before it is acted on.
    """
    if exc.code not in _RECOVERABLE_EXECUTOR_CODES:
        return None
    if not await recovery_service.may_retry(session, run.id, operation):
        return None
    try:
        decision = await recovery_service.decide(
            session,
            operation=operation,
            error_code=exc.code,
            technical_message=str(exc),
            allowed_recoveries=["retry", "stop"],
            study_session_id=run.study_session_id,
            task_attempt_id=run.task_attempt_id,
            model_run_id=run.id,
        )
    except Exception:
        logger.exception("recovery agent failed for run %s", run.id)
        return None
    # The agent proposes; the worker only retries when it chose retry (the budget was
    # checked above). Record the decision either way as the audit; only a retry decision
    # yields a pending attempt the caller will execute.
    should_retry = decision.recovery_action == "retry" and not decision.requires_confirmation
    attempt = await recovery_service.record_attempt(
        session,
        model_run_id=run.id,
        operation=operation,
        error_code=exc.code,
        decision=decision,
        succeeded=None if should_retry else False,
    )
    return attempt if should_retry else None


async def process_run(claimed: ModelRun) -> None:
    """Execute one claimed run to a terminal state.

    Uses its own DB session (the worker owns the run now). ``claimed`` was loaded in the
    claiming session, which has since closed, so re-load the run *in this* session before
    mutating it — otherwise the ORM instance is detached. Loads the plan + dataset, runs
    the executor with DB-persisted progress + cancellation polling, then completes or
    fails the run. Any unexpected error fails the run rather than crashing the loop.
    """
    async with SessionLocal() as session:
        run = await session.get(ModelRun, claimed.id)
        if run is None:  # pragma: no cover - defensive; the row was just claimed
            logger.error("claimed run %s vanished before processing", claimed.id)
            return
        plan_row = await session.get(ExperimentPlanRow, run.experiment_plan_id)
        dataset = await session.get(Dataset, run.dataset_id)
        if plan_row is None or dataset is None:
            await model_run_service.fail_run(
                session,
                run,
                error_code="MISSING_INPUTS",
                error_message="experiment plan or dataset no longer exists",
            )
            return
        if not plan_row.confirmed:
            await model_run_service.fail_run(
                session,
                run,
                error_code="PLAN_NOT_CONFIRMED",
                error_message="the experiment plan is not confirmed",
            )
            return

        ctx = CorrelationContext(
            study_session_id=run.study_session_id,
            condition_run_id=run.condition_run_id,
            task_attempt_id=run.task_attempt_id,
            model_run_id=run.id,
            agent_role="deterministic_executor",
            stage="run",
        )
        telemetry = AgentTelemetry(session, ctx)
        call_tool = _make_call_tool(session, telemetry)

        async def on_progress(status: str, stage: str) -> None:
            await model_run_service.set_progress(session, run.id, status=status, stage=stage)

        async def cancelled() -> bool:
            return await model_run_service.is_cancelled(session, run.id)

        plan_contract = experiment_plan_service.plan_contract_from_row(plan_row)
        # Setup step-5 evaluation-editor params live only on the row (not the LLM
        # contract) — legacy-fallback to the executor's historical defaults for a plan
        # saved before these columns existed, mirroring experiment_plan_service.to_response.
        evaluation_params = executor.EvaluationParams(
            cv_folds=(
                plan_row.cv_folds
                if plan_row.cv_folds is not None
                else experiment_plan_service.DEFAULT_CV_FOLDS
            ),
            split_seed=(
                plan_row.split_seed
                if plan_row.split_seed is not None
                else experiment_plan_service.DEFAULT_SPLIT_SEED
            ),
            split_train_percent=(
                plan_row.split_train_percent
                if plan_row.split_train_percent is not None
                else experiment_plan_service.DEFAULT_SPLIT_TRAIN_PERCENT
            ),
            split_preserve_order=(
                plan_row.split_preserve_order
                if plan_row.split_preserve_order is not None
                else experiment_plan_service.DEFAULT_SPLIT_PRESERVE_ORDER
            ),
        )

        # Per-column type overrides from the latest confirmed domain spec become type-cast
        # filters prepended to training (baked into the FilteredClassifier for parity).
        # Values were validated at save time; re-derive defensively and skip on any issue
        # rather than fail the run over a stored override.
        override_filters: list[dict] = []
        latest_spec = await domain_spec_service.get_latest(session, dataset.id)
        if latest_spec is not None and latest_spec.columns:
            try:
                override_filters = type_override.override_filters(
                    dataset.attributes or [],
                    latest_spec.columns,
                    target_column=latest_spec.target_column,
                )
            except type_override.IllegalTypeOverride:
                logger.warning(
                    "run %s: ignoring illegal stored type override(s)", run.id
                )

        # Per-phase wall-clock for this run, logged once at the end. Diagnostic only —
        # see app/services/run_timing.py. Constructed here (not per executor attempt) so
        # a recovery retry's phases accumulate into the same summary, which is what you
        # want when asking "why did this run take four minutes".
        timings = RunTimings(run.id)

        async def _execute():
            return await executor.run_experiment(
                plan_contract,
                weka_dataset=dataset.weka_name,
                run_id=run.id.rsplit("_", 1)[-1],
                call_tool=call_tool,
                on_progress=on_progress,
                is_cancelled=cancelled,
                override_filters=override_filters,
                dataset_attributes=dataset.attributes or [],
                evaluation_params=evaluation_params,
                timings=timings,
            )

        # Bounded recovery loop (master §5.7). The executor run is the recovery
        # *operation*; its ``ExecutorError.code`` names what failed. On a recoverable
        # failure the Recovery agent decides; the hard limits (≤1 retry/op, ≤2/run) are
        # enforced by ``recovery_service`` (via ``_attempt_recovery``), never by the
        # model. ``pending_attempt`` is the authorised-but-not-yet-resolved retry row;
        # its outcome is stamped once the next iteration succeeds or fails.
        pending_attempt = None
        while True:
            try:
                report, candidates = await _execute()
            except executor.ExecutorError as exc:
                if exc.code == "CANCELLED":
                    logger.info("run %s cancelled", run.id)
                    timings.log_summary(note="cancelled")
                    # request_cancel already set 'cancelled'; ensure it sticks.
                    await model_run_service.request_cancel(session, run.id)
                    return
                if pending_attempt is not None:
                    # The retry we authorised last iteration also failed; close it out.
                    await recovery_service.mark_attempt_result(
                        session, pending_attempt, succeeded=False
                    )
                    pending_attempt = None
                pending_attempt = await _attempt_recovery(
                    session, run, operation="execution", exc=exc
                )
                if pending_attempt is not None:
                    continue  # retry within budget
                # Persist per-candidate errors on a terminal failure so the UI can explain
                # why (NO_MODEL carries them; other codes don't). Only the terminal path
                # writes candidate rows — an authorised retry above `continue`s without
                # persisting, so a run gets exactly one set of rows.
                timings.log_summary(note=f"failed:{exc.code}")
                await model_run_service.fail_run(
                    session,
                    run,
                    error_code=exc.code,
                    error_message=str(exc),
                    candidates=getattr(exc, "candidates", None),
                )
                return
            except Exception as exc:
                logger.exception("run %s failed unexpectedly", run.id)
                timings.log_summary(note="failed:UNEXPECTED")
                await model_run_service.fail_run(
                    session, run, error_code="UNEXPECTED", error_message=str(exc)
                )
                return
            break

        if pending_attempt is not None:
            # The retry that produced this success — record that it worked.
            await recovery_service.mark_attempt_result(session, pending_attempt, succeeded=True)

        with timings.phase("persist:complete_run"):
            await model_run_service.complete_run(
                session, run, report=report, candidates=candidates
            )
        logger.info("run %s completed: selected %s", run.id, report.selected_model_id)
        # The run is user-visibly done here. Log the pipeline breakdown *before* the
        # model-card pre-build so the split between "time the participant waited" and
        # "time the worker stayed busy afterwards" is legible in the log.
        timings.log_summary(note="pipeline (user-visible wait ends here)")

        # Pre-build every candidate's model card now, in the background, so the
        # leaderboard's info-chip modal is instant on first click instead of waiting
        # on a live LLM call. Best-effort: the run is already completed above, so a
        # card failing to generate here (LLM outage, validation error) must not
        # surface as a run failure — model_card_service logs and skips per candidate.
        try:
            # Timed per candidate inside (``model_card:<id>``), not wrapped here — a
            # wrapper phase would double-count against its own children in the summary.
            await model_run_service.prebuild_model_cards(session, run, timings=timings)
        except Exception:
            logger.exception("model card pre-build failed for run %s", run.id)
        # Second summary: the same phases plus the post-completion card loop, so the
        # worker-occupancy cost (which gates the next queued run) is visible too.
        timings.log_summary(note="full worker occupancy incl. model cards")


async def run_once() -> bool:
    """Reclaim stale runs, then claim + process at most one run.

    Returns True if a run was processed (so the caller can poll again immediately
    instead of sleeping), False if the queue was empty.
    """
    async with SessionLocal() as session:
        reclaimed = await model_run_service.reclaim_stale_runs(session)
        if reclaimed:
            logger.info("reclaimed %d stale run(s)", reclaimed)
        run = await model_run_service.claim_next_run(session)
    if run is None:
        return False
    logger.info("claimed run %s", run.id)
    await process_run(run)
    return True


async def run_forever() -> None:
    """The worker main loop: poll for jobs, sleep when idle."""
    logging.basicConfig(
        level=settings.log_level,
        format="%(asctime)s %(levelname)s %(name)s %(message)s",
    )
    logger.info(
        "model-runner worker started (poll=%.1fs, timeout=%ds)",
        settings.worker_poll_interval_seconds,
        settings.worker_run_timeout_seconds,
    )
    while True:
        try:
            worked = await run_once()
        except Exception:
            logger.exception("worker loop error")
            worked = False
        if not worked:
            await asyncio.sleep(settings.worker_poll_interval_seconds)


def main() -> None:
    asyncio.run(run_forever())


if __name__ == "__main__":
    main()
