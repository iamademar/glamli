"""Recovery and Diagnosis agent orchestration + limit enforcement (plan 10, master §5.7).

Two halves, mirroring how the other agent slices split LLM proposal from deterministic
policy:

* **decide** — the LLM agent. Given ONE structured error (its machine-readable ``code``,
  the technical message, and the ``allowed_recoveries`` from the enriched MCP error
  shape, master §10.5), it returns a single validated
  ``glamli_contracts.RecoveryDecision``: a plain-language diagnosis, exactly one recovery
  action from the approved set, whether the participant must confirm, and a
  participant-facing message. It has **no tools** — it never writes code and never loops
  (its allowlist is empty, ``app/agents/roles.py``). The frozen ``recovery/v1`` prompt is
  untouched.

* **may_retry / record_attempt** — deterministic, NO LLM. The hard limits (master §5.7)
  are enforced *here*, not by the model: at most **1 automatic retry per operation** and
  **2 total recovery attempts per model run**. The agent may *choose* ``retry``; the
  worker only honours it when :func:`may_retry` says the budget allows, and otherwise
  treats the run as stopped. Every attempt is persisted as a ``recovery_attempts`` row —
  the durable audit of what was diagnosed, chosen, and whether the retry succeeded.
"""

from __future__ import annotations

from glamli_contracts import RecoveryDecision
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.llm import LLMNotConfigured, llm_model_version, structured_model
from app.agents.prompts import load_prompt, register_prompt_version
from app.agents.roles import AgentRole
from app.agents.telemetry import AgentTelemetry, CorrelationContext, now_ms
from app.agents.tone import DEFAULT_TONE, tone_for
from app.config import settings
from app.core import ids
from app.models.recovery_attempt import RecoveryAttempt

#: Hard limits (master §5.7). The worker enforces these; the LLM never sees a budget.
MAX_RETRIES_PER_OPERATION = 1
MAX_ATTEMPTS_PER_RUN = 2


class RecoveryError(RuntimeError):
    """The Recovery agent produced no valid output (LLM or validation)."""


def _human_prompt(
    *, operation: str, error_code: str, technical_message: str, allowed_recoveries: list[str]
) -> str:
    """State the single structured error the agent must diagnose and recover from."""
    allowed = ", ".join(allowed_recoveries) if allowed_recoveries else "stop"
    return "\n".join(
        [
            "A single operation failed during the experiment. Diagnose it and choose "
            "exactly one recovery action.",
            "",
            f"- Failed operation: {operation}",
            f"- Error code: {error_code}",
            f"- Technical message: {technical_message}",
            f"- Recovery actions allowed for this error: {allowed}.",
            "",
            "Choose recovery_action ONLY from: retry, exclude_column, "
            "change_transformation, ask_user, stop. Prefer one of the allowed actions "
            "above. If the problem changes what the task means, set requires_confirmation "
            "and choose ask_user. Never invent a fix outside these actions.",
        ]
    )


async def attempts_for_run(session: AsyncSession, model_run_id: str) -> int:
    """Total recovery attempts recorded for ``model_run_id`` so far."""
    count = await session.scalar(
        select(func.count())
        .select_from(RecoveryAttempt)
        .where(RecoveryAttempt.model_run_id == model_run_id)
    )
    return int(count or 0)


async def attempts_for_operation(
    session: AsyncSession, model_run_id: str, operation: str
) -> int:
    """Recovery attempts recorded for one ``operation`` of ``model_run_id`` so far."""
    count = await session.scalar(
        select(func.count())
        .select_from(RecoveryAttempt)
        .where(
            RecoveryAttempt.model_run_id == model_run_id,
            RecoveryAttempt.operation == operation,
        )
    )
    return int(count or 0)


async def may_retry(session: AsyncSession, model_run_id: str, operation: str) -> bool:
    """Whether an automatic retry of ``operation`` is still within the hard limits.

    True only if this operation has not already used its single automatic retry AND the
    run has not exhausted its two total recovery attempts (master §5.7). The check is
    against the *already-recorded* attempts, so :func:`record_attempt` must run before
    the retry it authorises."""
    if await attempts_for_operation(session, model_run_id, operation) >= MAX_RETRIES_PER_OPERATION:
        return False
    if await attempts_for_run(session, model_run_id) >= MAX_ATTEMPTS_PER_RUN:
        return False
    return True


async def record_attempt(
    session: AsyncSession,
    *,
    model_run_id: str,
    operation: str,
    error_code: str,
    decision: RecoveryDecision,
    succeeded: bool | None = None,
) -> RecoveryAttempt:
    """Persist one ``recovery_attempts`` row for a decision (the durable audit)."""
    attempt_number = (await attempts_for_operation(session, model_run_id, operation)) + 1
    row = RecoveryAttempt(
        id=ids.new_recovery_attempt_id(),
        model_run_id=model_run_id,
        operation=operation,
        error_code=error_code,
        attempt_number=attempt_number,
        recovery_action=decision.recovery_action,
        requires_confirmation=decision.requires_confirmation,
        user_message=decision.user_message,
        succeeded=succeeded,
    )
    session.add(row)
    await session.commit()
    await session.refresh(row)
    return row


async def mark_attempt_result(
    session: AsyncSession, attempt: RecoveryAttempt, *, succeeded: bool
) -> None:
    """Set the outcome of a previously-recorded retry attempt."""
    attempt.succeeded = succeeded
    await session.commit()


async def decide(
    session: AsyncSession,
    *,
    operation: str,
    error_code: str,
    technical_message: str,
    allowed_recoveries: list[str],
    study_session_id: str | None,
    model_run_id: str,
    task_attempt_id: str | None = None,
    participant_code: str | None = None,
    stage: str = "run",
) -> RecoveryDecision:
    """Run the Recovery agent over one structured error; return a RecoveryDecision.

    Records full agent/llm telemetry (no ``chat_messages`` row — this is a structured
    decision surface; the participant-facing message is persisted on the
    ``recovery_attempts`` row). Raises :class:`RecoveryError` on LLM/validation failure
    and ``LLMNotConfigured`` when no model is configured."""
    ctx = CorrelationContext(
        participant_code=participant_code,
        study_session_id=study_session_id,
        task_attempt_id=task_attempt_id,
        model_run_id=model_run_id,
        agent_role=AgentRole.RECOVERY.value,
        stage=stage,
    )
    telemetry = AgentTelemetry(session, ctx)
    await register_prompt_version(session, settings.agent_prompt_version)
    agent_run_id = await telemetry.start_agent_run(
        prompt_version=settings.agent_prompt_version
    )

    system = load_prompt("recovery", settings.agent_prompt_version)
    human = _human_prompt(
        operation=operation,
        error_code=error_code,
        technical_message=technical_message,
        allowed_recoveries=allowed_recoveries,
    )
    tone = (
        await tone_for(session, study_session_id=study_session_id)
        if study_session_id
        else DEFAULT_TONE
    )

    started = now_ms()
    try:
        model = structured_model(RecoveryDecision)
        decision: RecoveryDecision = await model.ainvoke(
            [
                ("system", system),
                ("system", tone),
                ("human", human),
            ]
        )
    except LLMNotConfigured:
        await telemetry.finish_agent_run(
            agent_run_id, status="failed", error_code="LLMNotConfigured"
        )
        raise
    except Exception as exc:
        await telemetry.record_llm_call(
            agent_run_id=agent_run_id,
            model_version=llm_model_version(),
            status="failed",
            structured_output_valid=False,
            latency_ms=int(now_ms() - started),
            error_code=type(exc).__name__,
        )
        await telemetry.finish_agent_run(
            agent_run_id, status="failed", output_valid=False, error_code=type(exc).__name__
        )
        raise RecoveryError(str(exc)) from exc

    await telemetry.record_llm_call(
        agent_run_id=agent_run_id,
        model_version=llm_model_version(),
        status="completed",
        structured_output_valid=True,
        latency_ms=int(now_ms() - started),
    )
    await telemetry.finish_agent_run(agent_run_id, status="completed", output_valid=True)
    return decision
