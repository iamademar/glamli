"""Feature explanations orchestration (plan 08 follow-up, master §8 Stage 3, §11).

Drafts one plain-language ML-treatment explanation per dataset column, used by the
Setup stage's per-feature modal so a novice understands how each column is used to build
the model (numeric feature, one-hot encoded, dropped identifier, boolean, target) — and
grounded in the dataset's *real* values, not hardcoded placeholders.

Same **pre-fetch + single structured call** shape as the column-descriptions agent,
reusing the read-only ``TASK_FRAMING`` allowlist (active in the ``setup`` stage). The
output is a UI affordance only: it is generated on demand and written to no table (no
persistence, no ``chat_messages`` row). Hallucinated column names are filtered against the
real schema, mirroring the column-descriptions service's column-validation rule.
"""

from __future__ import annotations

from glamli_contracts import FeatureExplanation, FeatureExplanations
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.llm import LLMNotConfigured, llm_model_version, structured_model
from app.agents.prompts import load_prompt, register_prompt_version
from app.agents.roles import AgentRole
from app.agents.telemetry import AgentTelemetry, CorrelationContext, now_ms
from app.agents.tone import tone_for
from app.config import settings
from app.models.dataset import Dataset
from app.services import dataset_familiarity_service, weka_facts


class FeatureExplanationsError(RuntimeError):
    """The feature-explanations agent produced no valid output (LLM or validation)."""


def _facts(dataset: Dataset) -> dict:
    """Verified-fact context from the stored profile only (no histogram — outside the
    TASK_FRAMING allowlist), the same field set ``weka_facts.facts_prompt`` consumes."""
    return {
        "weka_name": dataset.weka_name,
        "attributes": dataset.attributes,
        "class_attribute": dataset.class_attribute,
        "num_instances": dataset.num_instances,
        "summary": dataset.summary,
        "original_filename": dataset.original_filename,
        "user_metadata": dataset.user_metadata,
    }


def _human_prompt(dataset: Dataset) -> str:
    return "\n".join(
        [
            weka_facts.facts_prompt(_facts(dataset)),
            "",
            "Write one ML-treatment explanation for each column listed above — what it is, "
            "how the model will treat it, and why — in the voice of someone explaining it to "
            "a beginner. Use only the real column names, and build any example from the real "
            "category values shown above (never invent values).",
        ]
    )


def _to_explanations(
    result: FeatureExplanations, dataset: Dataset
) -> dict[str, FeatureExplanation]:
    """Collapse the flat list to one entry per real column, dropping hallucinated names.

    Mirrors the column-descriptions service: the prompt says to use real columns, but we
    validate defensively. The first entry with a non-empty explanation for a column wins."""
    valid = {a.get("name") for a in (dataset.attributes or [])}
    out: dict[str, FeatureExplanation] = {}
    for e in result.explanations:
        explanation = (e.explanation or "").strip()
        if not explanation or e.column not in valid or e.column in out:
            continue
        out[e.column] = e
    return out


async def generate_explanations(
    session: AsyncSession,
    *,
    dataset: Dataset,
    study_session_id: str,
    task_attempt_id: str | None = None,
    participant_code: str | None = None,
    stage: str = "setup",
) -> dict[str, FeatureExplanation]:
    """Generate one ML-treatment explanation per column for ``dataset``; keyed by column name.

    Records full agent/llm telemetry (no ``chat_messages`` row, no persistence — this is a
    generate-on-demand UI surface). Raises :class:`FeatureExplanationsError` on
    LLM/validation failure (the route maps it), ``LLMNotConfigured`` if no model is
    configured."""
    ctx = CorrelationContext(
        participant_code=participant_code,
        study_session_id=study_session_id,
        task_attempt_id=task_attempt_id,
        agent_role=AgentRole.TASK_FRAMING.value,
        stage=stage,
    )
    telemetry = AgentTelemetry(session, ctx)
    await register_prompt_version(session, settings.agent_prompt_version)
    agent_run_id = await telemetry.start_agent_run(
        prompt_version=settings.agent_prompt_version
    )

    system = load_prompt("feature_explanations", settings.agent_prompt_version)
    human = _human_prompt(dataset)
    tone = await tone_for(session, study_session_id=study_session_id)
    familiarity = await dataset_familiarity_service.familiarity_for(session, dataset_id=dataset.id)
    tone = f"{tone}\n\n{familiarity}"

    started = now_ms()
    try:
        # One explanation per column in a single response: needs the dedicated (larger)
        # completion cap or a wide dataset truncates mid-JSON and the call 422s.
        model = structured_model(
            FeatureExplanations, max_tokens=settings.llm_max_tokens_feature_explanations
        )
        result: FeatureExplanations = await model.ainvoke(
            [("system", system), ("system", tone), ("human", human)]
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
        raise FeatureExplanationsError(str(exc)) from exc

    await telemetry.record_llm_call(
        agent_run_id=agent_run_id,
        model_version=llm_model_version(),
        status="completed",
        structured_output_valid=True,
        latency_ms=int(now_ms() - started),
    )

    explanations = _to_explanations(result, dataset)
    await telemetry.finish_agent_run(agent_run_id, status="completed", output_valid=True)
    return explanations
