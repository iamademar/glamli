"""Results Explainer agent orchestration (plan 10, master §5.6, §8 Stage 5).

The Predict/Run-stage agent that turns a *verified* ``ModelReport`` into a
plain-language ``UserExplanation`` for the participant. It never produces or alters
results: its only input is the validated report (and, for a single case, the
verified prediction), and its output is validated against the
``glamli_contracts.UserExplanation`` contract before it is persisted or shown
(master §6).

Mirrors ``experiment_plan_service.propose_plan``: the frozen ``results_explainer/v1``
system prompt + the per-participant tone from ``app.agents.tone.tone_for``, a
deterministic ``structured_model`` call, and full ``agent_runs``/``llm_calls``
telemetry (no ``chat_messages`` row — the explanation is a structured surface
persisted on the ``predictions`` row).

The agent is given no modification tools; the report is authoritative. Read-only
diagnostics could be folded in later (its allowlist permits ``weka_diag_*``), but v1
is report-only so the explanation can never drift from the verified numbers.
"""

from __future__ import annotations

from glamli_contracts import ModelReport, UserExplanation
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.llm import LLMNotConfigured, llm_model_version, structured_model
from app.agents.prompts import load_prompt, register_prompt_version
from app.agents.roles import AgentRole
from app.agents.telemetry import AgentTelemetry, CorrelationContext, now_ms
from app.agents.tone import tone_for
from app.config import settings


class ResultsExplainerError(RuntimeError):
    """The Results Explainer agent produced no valid output (LLM or validation)."""


def _report_facts(report: ModelReport) -> str:
    """A compact, honest facts block from the verified report.

    Only what is in the report is stated; the LLM is told these are the model's
    evidence so it can distinguish them from its own interpretation."""
    lines = [
        "Here is the VERIFIED model report. State only what it contains; never invent "
        "numbers or claim performance it does not show.",
        "",
        f"- Selected model: {report.selected_model_label} (id {report.selected_model_id})",
        f"- Primary metric: {report.primary_metric_name} = {report.primary_metric_value}",
        f"- Baseline {report.primary_metric_name}: {report.baseline_metric_value}",
    ]
    if report.class_distribution:
        dist = ", ".join(f"{k}: {v}" for k, v in report.class_distribution.items())
        lines.append(f"- Class distribution: {dist}")
    if report.confusion_matrix:
        lines.append(f"- Confusion matrix: {report.confusion_matrix}")
    if report.residual_summary:
        lines.append(f"- Residual summary: {report.residual_summary}")
    if report.candidate_results:
        others = ", ".join(
            f"{c.model_label} ({report.primary_metric_name} {c.primary_metric_value})"
            for c in report.candidate_results
        )
        lines.append(f"- All candidates tried: {others}")
    if report.limitations:
        lines.append(f"- Known limitations: {'; '.join(report.limitations)}")
    if report.warnings:
        lines.append(f"- Warnings from the run: {'; '.join(report.warnings)}")
    return "\n".join(lines)


def _prediction_facts(
    *, predicted_label: str, distribution: dict[str, float] | None, confidence: float | None
) -> str:
    """The single-case block appended when explaining one prediction (best-effort)."""
    lines = [
        "",
        "The participant asked about ONE specific case. The model's VERIFIED prediction:",
        f"- Predicted: {predicted_label}",
    ]
    if distribution:
        probs = ", ".join(f"{k}: {round(v, 3)}" for k, v in distribution.items())
        lines.append(f"- Class probabilities: {probs}")
    if confidence is not None:
        lines.append(f"- Confidence (highest class probability): {round(confidence, 3)}")
    lines.append(
        "Explain this prediction plainly; a probability is not a guarantee, and one "
        "case does not prove the model is right in general."
    )
    return "\n".join(lines)


async def explain_report(
    session: AsyncSession,
    *,
    report: ModelReport,
    study_session_id: str,
    model_run_id: str,
    prediction: dict | None = None,
    task_attempt_id: str | None = None,
    participant_code: str | None = None,
    stage: str = "predict",
) -> UserExplanation:
    """Run the Results Explainer over a verified ``report``; return a UserExplanation.

    ``prediction`` (optional) is a single verified case — ``{"predicted_label",
    "distribution", "confidence"}`` — so the same agent can explain one prediction as
    well as the overall report. Records full agent/llm telemetry. Raises
    :class:`ResultsExplainerError` on LLM/validation failure (the caller maps it),
    and ``LLMNotConfigured`` when no model is configured (→502)."""
    ctx = CorrelationContext(
        participant_code=participant_code,
        study_session_id=study_session_id,
        model_run_id=model_run_id,
        task_attempt_id=task_attempt_id,
        agent_role=AgentRole.RESULTS_EXPLAINER.value,
        stage=stage,
    )
    telemetry = AgentTelemetry(session, ctx)
    await register_prompt_version(session, settings.agent_prompt_version)
    agent_run_id = await telemetry.start_agent_run(
        prompt_version=settings.agent_prompt_version
    )

    system = load_prompt("results_explainer", settings.agent_prompt_version)
    human = _report_facts(report)
    if prediction is not None:
        human += "\n" + _prediction_facts(
            predicted_label=prediction["predicted_label"],
            distribution=prediction.get("distribution"),
            confidence=prediction.get("confidence"),
        )
    tone = await tone_for(session, study_session_id=study_session_id)

    started = now_ms()
    try:
        model = structured_model(UserExplanation)
        explanation: UserExplanation = await model.ainvoke(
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
        raise ResultsExplainerError(str(exc)) from exc

    await telemetry.record_llm_call(
        agent_run_id=agent_run_id,
        model_version=llm_model_version(),
        status="completed",
        structured_output_valid=True,
        latency_ms=int(now_ms() - started),
    )
    await telemetry.finish_agent_run(agent_run_id, status="completed", output_valid=True)
    return explanation
