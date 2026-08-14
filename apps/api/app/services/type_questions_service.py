"""Type-tab follow-up questions orchestration (Domain column modal).

Generates the clickable follow-up questions shown under the **Type** tab of the Domain
column modal. Unlike the Explore questions agent — one call per dataset, covering every
column and tile — this one is scoped to a **single column at a single effective type**,
because the questions describe the controls that specific cast puts on screen (the
binning strategy and group table, the rare-value merge, or the plain numeric stats).

That scoping is why the frontend caches per ``(column, type)`` and only calls when the
Type tab is actually opened: switching the type is a new question set, but tuning the
strategy or dragging the bin slider reuses the cached one.

Same **pre-fetch + single structured call** shape as ``explore_questions_service``,
reusing the read-only ``ASSISTANT_CHAT`` allowlist (already active in the ``domain``
stage). Persists no ``chat_messages`` row — these are UI affordances, not transcript
turns — only agent/llm telemetry.
"""

from __future__ import annotations

from glamli_contracts import TypeQuestions
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.llm import LLMNotConfigured, llm_model_version, structured_model
from app.agents.prompts import load_prompt, register_prompt_version
from app.agents.roles import AgentRole
from app.agents.telemetry import AgentTelemetry, CorrelationContext, now_ms
from app.agents.tone import tone_for
from app.config import settings
from app.models.dataset import Dataset
from app.services import dataset_familiarity_service, weka_facts

# Bound how many questions reach the UI so a verbose model can't flood the pill row.
# Matches the prompt's "2 to 3" instruction defensively.
_MAX_QUESTIONS = 3

# How each cast is described to the model. Keyed by the *effective* type the user has
# selected, which is what the Type tab renders its controls from — ``nominal_binned`` is
# a Discretize cast rather than a real WEKA attribute type, so it only ever arrives here
# as an override target (see the frontend's ``BINNED``).
_TYPE_CONTEXT: dict[str, str] = {
    "numeric": (
        "numeric — the column is used exactly as it is, with no transformation. The "
        "screen shows its real min, median, mean and max, and sometimes a note that "
        "most rows cluster near the median with a long tail."
    ),
    "nominal_binned": (
        "nominal (binned) — the numeric column is cut into ordered ranges. The screen "
        "shows a strategy choice (equal-width ranges / equal-size groups / guided by "
        "target), a slider for how many groups, sometimes a 'let the system pick' "
        "checkbox, and a table of the groups the model will see."
    ),
    "nominal": (
        "nominal (categories) — the column's values are used as categories. The screen "
        "shows a slider that merges values appearing in fewer than N rows into one "
        "'other' category, a table of the values the model will see, and a warning that "
        "a value never seen in training can't be predicted on."
    ),
}

# The cast description used when a column is at a type with no tuning controls (text,
# date): the tab still shows the type dropdown, so questions about the choice itself
# remain useful.
_DEFAULT_TYPE_CONTEXT = (
    "{weka_type} — the Type tab shows the type dropdown for this column, but this cast "
    "has no further controls to tune."
)


class TypeQuestionsError(RuntimeError):
    """The Type questions agent produced no valid output (LLM or validation)."""


class UnknownColumnError(ValueError):
    """The requested column is not in the dataset's schema."""


def _type_context(weka_type: str) -> str:
    """Describe what the Type tab renders for ``weka_type`` (fed to the model)."""
    return _TYPE_CONTEXT.get(weka_type) or _DEFAULT_TYPE_CONTEXT.format(weka_type=weka_type)


def _questions_prompt(column: str, weka_type: str) -> str:
    """The task ask appended after the verified-facts block (the human turn)."""
    return (
        f"The user is looking at the column '{column}' on the Domain screen's Type tab. "
        f"Its type is currently set to: {_type_context(weka_type)}\n\n"
        "From the verified facts above, write 2-3 short follow-up questions this user "
        f"would click to ask about '{column}' at this type — about the controls in front "
        "of them right now, not another cast. Questions only, in the user's voice. Name "
        f"'{column}' explicitly in each one rather than saying 'this column'."
    )


def _clean(result: TypeQuestions) -> list[str]:
    """Trim, de-duplicate and cap the model's questions."""
    out: list[str] = []
    for raw in result.questions:
        text = (raw or "").strip()
        if not text or text in out:
            continue
        out.append(text)
        if len(out) >= _MAX_QUESTIONS:
            break
    return out


async def generate_questions(
    session: AsyncSession,
    *,
    dataset: Dataset,
    column: str,
    weka_type: str,
    study_session_id: str,
    task_attempt_id: str | None = None,
    participant_code: str | None = None,
    stage: str = "domain",
) -> list[str]:
    """Generate Type-tab follow-up questions for one ``column`` at ``weka_type``.

    Records full agent/llm telemetry (no chat_messages row). Raises
    :class:`UnknownColumnError` when ``column`` is not in the dataset schema (checked
    before any LLM spend), :class:`TypeQuestionsError` on LLM/validation failure,
    ``LLMNotConfigured`` if no model is configured, and ``weka_mcp.WekaMcpError``
    bubbles for pre-fetch transport failures the route maps to 502.
    """
    valid_columns = {a.get("name") for a in (dataset.attributes or [])}
    if column not in valid_columns:
        raise UnknownColumnError(f"{column!r} is not a column of this dataset")

    ctx = CorrelationContext(
        participant_code=participant_code,
        study_session_id=study_session_id,
        task_attempt_id=task_attempt_id,
        agent_role=AgentRole.ASSISTANT_CHAT.value,
        stage=stage,
    )
    telemetry = AgentTelemetry(session, ctx)
    await register_prompt_version(session, settings.agent_prompt_version)
    agent_run_id = await telemetry.start_agent_run(
        prompt_version=settings.agent_prompt_version
    )

    facts = await weka_facts.prefetch_facts(
        session, telemetry, agent_run_id, dataset, role=AgentRole.ASSISTANT_CHAT
    )

    system = load_prompt("type_questions", settings.agent_prompt_version)
    tone = await tone_for(session, study_session_id=study_session_id)
    familiarity = await dataset_familiarity_service.familiarity_for(
        session, dataset_id=dataset.id
    )
    tone = f"{tone}\n\n{familiarity}"
    human = "\n".join(
        [weka_facts.facts_prompt(facts), "", _questions_prompt(column, weka_type)]
    )

    started = now_ms()
    try:
        model = structured_model(TypeQuestions)
        result: TypeQuestions = await model.ainvoke(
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
        raise TypeQuestionsError(str(exc)) from exc

    await telemetry.record_llm_call(
        agent_run_id=agent_run_id,
        model_version=llm_model_version(),
        status="completed",
        structured_output_valid=True,
        latency_ms=int(now_ms() - started),
    )

    questions = _clean(result)
    await telemetry.finish_agent_run(agent_run_id, status="completed", output_valid=True)
    return questions
