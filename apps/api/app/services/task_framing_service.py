"""Task Framing orchestration (plan 07, master §5.2, §8 Stage 2, §11).

The Domain-stage agent. It *proposes* a structured ML problem for the user to confirm:
classification vs regression, a plausible target, the unit being predicted, likely
identifiers, possible target leakage, and the goal in plain business language. The user
keeps the final say (this is a proposal, not a commitment).

Same **pre-fetch + single structured call** design as Dataset Orientation:

1. Build the verified-fact context from the dataset profile already stored at upload
   (schema + per-attribute summary). Unlike orientation we do NOT fetch a class
   histogram: ``weka_histogram`` is not in the Task Framing allowlist (master §5.2), so
   we never even attempt it. The allowlisted reads (``weka_get_dataset`` /
   ``weka_dataset_summary`` / ``weka_attribute_stats``) are already reflected in the
   stored ``attributes`` + ``summary``.
2. Feed those facts (NOT raw rows — master §16) plus the per-participant tone from
   ``app.agents.tone.tone_for`` and the per-dataset familiarity tone from
   ``dataset_familiarity_service.familiarity_for`` into a single
   ``structured_model(ProblemSpecification)`` call, so the output is deterministic,
   bounded, and validated against the contract.

Server-side validation (master §5.2): the agent is told to use only real columns, but
we validate defensively against the actual schema — a hallucinated target is dropped and
hallucinated leakage columns are filtered. The surviving leakage list informs the
proposal and the user-confirmed spec. The agent does NOT propose columns to exclude from
the model — that is the participant's decision alone. No ``chat_messages`` row is written
(this is a structured proposal surface, like Explore questions, not a transcript turn).
"""

from __future__ import annotations

from glamli_contracts import ProblemSpecification
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.llm import LLMNotConfigured, llm_model_version, structured_model
from app.agents.prompts import load_prompt, register_prompt_version
from app.agents.roles import AgentRole
from app.agents.telemetry import AgentTelemetry, CorrelationContext, now_ms
from app.agents.tone import tone_for
from app.config import settings
from app.models.dataset import Dataset
from app.services import dataset_familiarity_service, task_framing_proposal_service, weka_facts


class TaskFramingError(RuntimeError):
    """The Task Framing agent produced no valid output (LLM or validation)."""


def _facts(dataset: Dataset) -> dict:
    """The verified-fact context for Task Framing, from the stored profile only.

    Same field set ``weka_facts.facts_prompt`` consumes, minus ``class_histogram``
    (``weka_histogram`` is outside this role's allowlist, so we never fetch it)."""
    return {
        "weka_name": dataset.weka_name,
        "attributes": dataset.attributes,
        "class_attribute": dataset.class_attribute,
        "num_instances": dataset.num_instances,
        "summary": dataset.summary,
        "original_filename": dataset.original_filename,
        "user_metadata": dataset.user_metadata,
    }


def _human_prompt(dataset: Dataset, business_question: str | None) -> str:
    """The facts block + the framing task ask (+ the user's question when given)."""
    parts = [
        weka_facts.facts_prompt(_facts(dataset)),
        "",
        "Frame this dataset as a single supervised machine-learning problem. Decide "
        "classification or regression, propose a plausible target column and the unit "
        "being predicted, list any columns that could leak the target, and state the "
        "goal in plain business language. "
        "Use only the real column names listed above. Ask one focused clarification "
        "question only if a decision genuinely depends on it.",
    ]
    if business_question:
        parts += ["", f"The participant's question: {business_question}"]
    return "\n".join(parts)


def _clean_leakage_reasons(
    reasons: list, leakage: list[str]
) -> list:
    """Keep only leakage reasons whose column survived the real-schema filter.

    Mirrors ``experiment_plan_service._clean_rationale`` and
    ``explore_column_narratives_service``'s provenance handling: the LLM may emit a
    reason for a column it didn't ultimately flag (or already hallucinated away), an
    empty ``theorized``, or a duplicate column — those are dropped rather than
    rejecting the whole proposal. A blank ``grounded`` is normalized to null with its
    ``grounded_source`` cleared (grounded/source are null exactly together). On a
    duplicate column, the first entry with a non-empty ``theorized`` wins."""
    allowed = set(leakage)
    seen: set[str] = set()
    out = []
    for item in reasons:
        column = getattr(item, "column", None)
        theorized = getattr(item, "theorized", None)
        if (
            column in allowed
            and column not in seen
            and isinstance(theorized, str)
            and theorized.strip()
        ):
            seen.add(column)
            grounded = (getattr(item, "grounded", None) or "").strip() or None
            out.append(
                item.model_copy(
                    update={
                        "grounded": grounded,
                        "grounded_source": item.grounded_source if grounded else None,
                        "theorized": theorized.strip(),
                    }
                )
            )
    return out


def _validate_spec(spec: ProblemSpecification, dataset: Dataset) -> ProblemSpecification:
    """Drop hallucinated columns from the proposed spec.

    The target is set to ``None`` if it is not a real column; the possible-leakage list is
    filtered to real columns. ``possible_leakage_reasons`` is filtered to match (only
    reasons for columns that survived the column filter). These cleaned lists still inform
    the proposal and the user-confirmed spec; no warning messages are produced."""
    valid = {a.get("name") for a in (dataset.attributes or [])}

    target = spec.target_column if spec.target_column in valid else None
    leakage = [c for c in spec.possible_leakage_columns if c in valid]
    leakage_reasons = _clean_leakage_reasons(spec.possible_leakage_reasons, leakage)
    return spec.model_copy(
        update={
            "target_column": target,
            "possible_leakage_columns": leakage,
            "possible_leakage_reasons": leakage_reasons,
        }
    )


async def propose_specification(
    session: AsyncSession,
    *,
    dataset: Dataset,
    study_session_id: str,
    task_attempt_id: str | None = None,
    participant_code: str | None = None,
    business_question: str | None = None,
    stage: str = "domain",
) -> ProblemSpecification:
    """Run the Task Framing agent over ``dataset``; return the proposed spec.

    Records full agent/llm telemetry (no ``chat_messages`` row). Raises
    :class:`TaskFramingError` on LLM/validation failure (the route maps it),
    ``LLMNotConfigured`` if no model is configured (→502)."""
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

    system = load_prompt("task_framing", settings.agent_prompt_version)
    human = _human_prompt(dataset, business_question)
    tone = await tone_for(session, study_session_id=study_session_id)
    familiarity = await dataset_familiarity_service.familiarity_for(session, dataset_id=dataset.id)
    tone = f"{tone}\n\n{familiarity}"

    started = now_ms()
    try:
        model = structured_model(ProblemSpecification)
        spec: ProblemSpecification = await model.ainvoke(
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
        raise TaskFramingError(str(exc)) from exc

    await telemetry.record_llm_call(
        agent_run_id=agent_run_id,
        model_version=llm_model_version(),
        status="completed",
        structured_output_valid=True,
        latency_ms=int(now_ms() - started),
    )

    spec = _validate_spec(spec, dataset)
    await task_framing_proposal_service.save(
        session, dataset=dataset, study_session_id=study_session_id, spec=spec
    )
    await telemetry.finish_agent_run(agent_run_id, status="completed", output_valid=True)
    return spec
