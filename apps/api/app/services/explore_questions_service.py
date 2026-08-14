"""Explore follow-up questions orchestration (master §5.3, §11).

Generates the clickable follow-up questions shown beside each column and data-quality
tile on the Explore screen. One structured LLM call per dataset (cached on the
frontend), grounded in the same verified WEKA facts as Dataset Orientation — questions
only; the answer is produced live by the chat agent when a question is sent.

Same **pre-fetch + single structured call** shape as the orientation agent, reusing the
read-only ``ASSISTANT_CHAT`` allowlist. Unlike orientation it persists no
``chat_messages`` row (these are UI affordances, not transcript turns) — only agent/llm
telemetry. Hallucinated column keys are filtered against the real schema, mirroring the
orientation service's column-validation rule.
"""

from __future__ import annotations

from glamli_contracts import ExploreFollowUps
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.llm import LLMNotConfigured, llm_model_version, structured_model
from app.agents.prompts import load_prompt, register_prompt_version
from app.agents.roles import AgentRole
from app.agents.telemetry import AgentTelemetry, CorrelationContext, now_ms
from app.agents.tone import tone_for
from app.config import settings
from app.models.dataset import Dataset
from app.services import dataset_familiarity_service, weka_facts

# The five data-quality tiles the Explore screen renders (master §5.3); the only
# valid keys for a tile-scoped question.
_TILE_KINDS = frozenset({"rows", "columns", "missing", "outliers", "duplicates"})

# Bound how many questions we keep per column / tile so a verbose model can't flood the
# UI. Matches the prompt's "1–2 each" instruction defensively.
_MAX_PER_KEY = 2


class ExploreQuestionsError(RuntimeError):
    """The Explore questions agent produced no valid output (LLM or validation)."""


def _questions_prompt() -> str:
    """The task ask appended after the verified-facts block (the human turn)."""
    return (
        "From the verified facts above, write short follow-up questions a user "
        "would click to ask about this dataset — 1–2 per interesting column "
        "and 1–2 per data-quality tile (rows, columns, missing, outliers, duplicates). "
        "Questions only, in the user's voice. Use only real column names."
    )


def _group(
    follow_ups: ExploreFollowUps, dataset: Dataset
) -> dict[str, dict[str, list[str]]]:
    """Group the flat question list into {columns: {name: [...]}, tiles: {kind: [...]}}.

    Drops column keys not in the real schema (defensive — the prompt says to use real
    columns, but we validate) and tile keys outside the known five. Caps each key."""
    valid_columns = {a.get("name") for a in (dataset.attributes or [])}
    columns: dict[str, list[str]] = {}
    tiles: dict[str, list[str]] = {}

    for q in follow_ups.questions:
        text = (q.question or "").strip()
        if not text:
            continue
        if q.scope == "column":
            if q.key not in valid_columns:
                continue  # hallucinated column — drop it
            bucket = columns.setdefault(q.key, [])
        elif q.scope == "tile":
            if q.key not in _TILE_KINDS:
                continue
            bucket = tiles.setdefault(q.key, [])
        else:  # pragma: no cover - schema constrains scope to column|tile
            continue
        if len(bucket) < _MAX_PER_KEY and text not in bucket:
            bucket.append(text)

    return {"columns": columns, "tiles": tiles}


async def generate_questions(
    session: AsyncSession,
    *,
    dataset: Dataset,
    study_session_id: str,
    task_attempt_id: str | None = None,
    participant_code: str | None = None,
    stage: str = "explore",
) -> dict[str, dict[str, list[str]]]:
    """Generate Explore follow-up questions for ``dataset``; grouped by scope.

    Records full agent/llm telemetry (no chat_messages row). Raises
    :class:`ExploreQuestionsError` on LLM/validation failure (the route maps it),
    ``LLMNotConfigured`` if no model is configured, and ``weka_mcp.WekaMcpError``
    bubbles for pre-fetch transport failures the route maps to 502.
    """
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

    system = load_prompt("explore_questions", settings.agent_prompt_version)
    tone = await tone_for(session, study_session_id=study_session_id)
    familiarity = await dataset_familiarity_service.familiarity_for(session, dataset_id=dataset.id)
    tone = f"{tone}\n\n{familiarity}"
    human = "\n".join([weka_facts.facts_prompt(facts), "", _questions_prompt()])

    started = now_ms()
    try:
        model = structured_model(ExploreFollowUps)
        follow_ups: ExploreFollowUps = await model.ainvoke(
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
        raise ExploreQuestionsError(str(exc)) from exc

    await telemetry.record_llm_call(
        agent_run_id=agent_run_id,
        model_version=llm_model_version(),
        status="completed",
        structured_output_valid=True,
        latency_ms=int(now_ms() - started),
    )

    grouped = _group(follow_ups, dataset)
    await telemetry.finish_agent_run(agent_run_id, status="completed", output_valid=True)
    return grouped
