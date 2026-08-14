"""Explore column narratives orchestration (master §5.3).

Generates the tone-adjusted natural-language description shown at the top of the
Explore column modal — what a column likely represents and why it matters *for this
dataset*, grounded in the same verified WEKA facts as the Explore follow-up
questions agent.

Same **pre-fetch + single structured call** shape as ``explore_questions_service``,
reusing the read-only ``ASSISTANT_CHAT`` allowlist: one call covers every column at
once (never per click), persists no ``chat_messages`` row (a UI affordance, not a
transcript turn) — only agent/llm telemetry. Hallucinated column keys are filtered
against the real schema, mirroring the orientation/questions services' validation rule.
"""

from __future__ import annotations

from glamli_contracts import ColumnNarratives
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.llm import LLMNotConfigured, llm_model_version, structured_model
from app.agents.prompts import load_prompt, register_prompt_version
from app.agents.roles import AgentRole
from app.agents.telemetry import AgentTelemetry, CorrelationContext, now_ms
from app.agents.tone import tone_for
from app.config import settings
from app.models.dataset import Dataset
from app.services import (
    column_description_draft_service,
    dataset_familiarity_service,
    explore_column_narrative_draft_service,
    weka_facts,
)


class ExploreColumnNarrativesError(RuntimeError):
    """The Explore column narratives agent produced no valid output (LLM or
    validation)."""


def _narratives_prompt() -> str:
    """The task ask appended after the verified-facts block (the human turn)."""
    return (
        "From the verified facts above, write a short description for every column "
        "explaining what it likely represents and why it matters in this dataset. "
        "One entry per real column name."
    )


def _to_narratives(
    narratives: ColumnNarratives, dataset: Dataset
) -> dict[str, dict]:
    """Collapse the flat narrative list to {column: {grounded, grounded_source,
    theorized}}, dropping any hallucinated column name and any item with blank
    ``theorized`` (the always-present part); first valid item per column wins.

    A blank/whitespace ``grounded`` is normalised to null (with its source), so a
    padded-but-empty grounded block never reaches the UI."""
    valid_columns = {a.get("name") for a in (dataset.attributes or [])}
    result: dict[str, dict] = {}
    for item in narratives.narratives:
        theorized = (item.theorized or "").strip()
        if not theorized or item.column not in valid_columns:
            continue
        if item.column in result:
            continue
        grounded = (item.grounded or "").strip() or None
        result[item.column] = {
            "grounded": grounded,
            "grounded_source": item.grounded_source if grounded else None,
            "theorized": theorized,
        }
    return result


def flatten_narrative(entry: dict) -> str:
    """Reduce a structured narrative to one human string for the shared
    ``column_description_drafts`` cache (which the Domain stage reads as a flat
    ``{column: note}`` map). Public so the Domain descriptions service flattens
    identically when it delegates drafting here.

    Grounded-first: the Domain column note is the data-supported *fact* only, not the
    model's interpretation. ``grounded`` is null for a column with no genuine fact
    (an opaque code, say), so fall back to ``theorized`` there — otherwise that card
    would draft blank. The structured split still lives in
    ``explore_column_narrative_drafts`` for the Explore modal; only this flattened copy
    changes."""
    grounded = (entry.get("grounded") or "").strip()
    theorized = (entry.get("theorized") or "").strip()
    return grounded or theorized


async def generate_narratives(
    session: AsyncSession,
    *,
    dataset: Dataset,
    study_session_id: str,
    task_attempt_id: str | None = None,
    participant_code: str | None = None,
    stage: str = "explore",
) -> dict[str, dict]:
    """Generate split-provenance column narratives for ``dataset``; keyed by column,
    each value ``{grounded, grounded_source, theorized}``.

    Records full agent/llm telemetry (no chat_messages row). Raises
    :class:`ExploreColumnNarrativesError` on LLM/validation failure (the route maps
    it), ``LLMNotConfigured`` if no model is configured, and ``weka_mcp.WekaMcpError``
    bubbles for pre-fetch transport failures the route maps to 502.

    Caches on two rows:
    - **Explore-only** ``explore_column_narrative_drafts`` — the *structured*
      narratives, read-through here so a reload skips the LLM and the modal can
      re-render the grounded/theorized split.
    - **Shared** ``column_description_drafts`` — a *flattened* ``{column: note}``
      map, write-only from here, so the description the user first sees on /explore
      still pre-fills /domain's column cards (Domain reads that row as flat strings
      and must never see the structured shape).
    """
    cached = await explore_column_narrative_draft_service.get_latest(
        session, dataset.id
    )
    if cached is not None:
        return explore_column_narrative_draft_service.to_response(cached)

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

    system = load_prompt("explore_column_narratives", settings.agent_prompt_version)
    tone = await tone_for(session, study_session_id=study_session_id)
    familiarity = await dataset_familiarity_service.familiarity_for(session, dataset_id=dataset.id)
    tone = f"{tone}\n\n{familiarity}"
    human = "\n".join([weka_facts.facts_prompt(facts), "", _narratives_prompt()])

    started = now_ms()
    try:
        model = structured_model(
            ColumnNarratives, max_tokens=settings.llm_max_tokens_column_narratives
        )
        narratives: ColumnNarratives = await model.ainvoke(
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
        raise ExploreColumnNarrativesError(str(exc)) from exc

    await telemetry.record_llm_call(
        agent_run_id=agent_run_id,
        model_version=llm_model_version(),
        status="completed",
        structured_output_valid=True,
        latency_ms=int(now_ms() - started),
    )

    result = _to_narratives(narratives, dataset)
    # Explore-only structured cache: a later /explore reload is a cache hit (no
    # re-generation) and can still render the grounded/theorized split.
    await explore_column_narrative_draft_service.save(
        session,
        dataset=dataset,
        study_session_id=study_session_id,
        narratives=result,
    )
    # Shared draft cache (flat): /domain pre-fills its column cards from this text.
    # Flatten so Domain keeps reading {column: note} strings.
    await column_description_draft_service.save(
        session,
        dataset=dataset,
        study_session_id=study_session_id,
        descriptions={col: flatten_narrative(entry) for col, entry in result.items()},
    )
    await telemetry.finish_agent_run(agent_run_id, status="completed", output_valid=True)
    return result
