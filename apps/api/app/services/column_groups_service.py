"""Column groups orchestration (slice 10 follow-up, master §8 Stage 5).

Clusters a dataset's input columns into a few named sections (e.g. "Person", "Contact",
"History") so the Predict form can present them as coherent groups instead of one flat
list of fields. One structured LLM call per dataset (the frontend seeds it once and
caches it), grounded in the same verified WEKA facts as the column-descriptions agent —
schema + per-attribute summary, never raw rows (master §16).

Mirrors ``column_descriptions_service`` (pre-fetch facts + a single ``structured_model``
call, reusing the read-only ``TASK_FRAMING`` allowlist active in the ``domain`` stage),
minus the Domain-welcome seeding — grouping is purely a Predict-form affordance. The
result is validated defensively against the real schema: hallucinated column names are
dropped, duplicates de-duped, and any input column the agent omitted is swept into a
trailing "Other" group so the form never silently loses a field.
"""

from __future__ import annotations

from dataclasses import dataclass

from glamli_contracts import ColumnGroups
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.llm import LLMNotConfigured, llm_model_version, structured_model
from app.agents.prompts import load_prompt, register_prompt_version
from app.agents.roles import AgentRole
from app.agents.telemetry import AgentTelemetry, CorrelationContext, now_ms
from app.agents.tone import tone_for
from app.config import settings
from app.models.dataset import Dataset
from app.services import dataset_familiarity_service, weka_facts

#: The catch-all section for input columns the agent left ungrouped, so a coverage gap
#: never drops a field from the form (mirrors the hallucination filter's defensiveness).
OTHER_GROUP_NAME = "Other"


class ColumnGroupsError(RuntimeError):
    """The column-groups agent produced no valid output (LLM or validation)."""


@dataclass(frozen=True)
class ColumnGroupsResult:
    """The named groups of a dataset's input columns, in display order.

    ``groups`` is a list of ``(name, columns)`` pairs; every input column appears in
    exactly one group (any the agent omitted are appended in a trailing "Other" group)."""

    groups: list[tuple[str, list[str]]]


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


def _input_columns(
    dataset: Dataset,
    *,
    target_column: str | None,
    excluded_columns: set[str],
) -> list[str]:
    """The real input columns to group, in the dataset's native order — every column
    except the target and any explicitly-excluded ones (identifiers / join keys)."""
    out: list[str] = []
    for a in dataset.attributes or []:
        name = a.get("name")
        if not name or name == target_column or name in excluded_columns:
            continue
        out.append(name)
    return out


def _human_prompt(dataset: Dataset, inputs: list[str]) -> str:
    return "\n".join(
        [
            weka_facts.facts_prompt(_facts(dataset)),
            "",
            "Cluster these input columns into 2–4 short, human-named sections for the "
            "prediction form, grouping by meaning (not data type). Put each column in "
            "exactly one section and use only the real column names:",
            ", ".join(inputs),
        ]
    )


def _to_groups(
    result: ColumnGroups,
    *,
    inputs: list[str],
) -> list[tuple[str, list[str]]]:
    """Project the agent's groups onto the real input columns, guaranteeing coverage.

    Mirrors the Explore/column-descriptions services: the prompt says to use real
    columns, but we validate defensively. Unknown names are dropped and each input
    column is placed in the first group that claims it (a column can't appear twice).
    Any input column the agent left out is appended to a trailing "Other" group, so the
    form renders every field even when the LLM's coverage is imperfect. Empty groups are
    dropped. Input order within a group follows the dataset's native attribute order."""
    valid = set(inputs)
    order = {name: i for i, name in enumerate(inputs)}
    assigned: set[str] = set()
    groups: list[tuple[str, list[str]]] = []
    for g in result.groups:
        members = [c for c in g.columns if c in valid and c not in assigned]
        if not members:
            continue
        assigned.update(members)
        members.sort(key=lambda c: order[c])
        name = (g.name or "").strip() or OTHER_GROUP_NAME
        groups.append((name, members))
    leftover = [c for c in inputs if c not in assigned]
    if leftover:
        groups.append((OTHER_GROUP_NAME, leftover))
    return groups


async def generate_groups(
    session: AsyncSession,
    *,
    dataset: Dataset,
    study_session_id: str,
    target_column: str | None = None,
    excluded_columns: list[str] | None = None,
    task_attempt_id: str | None = None,
    participant_code: str | None = None,
    stage: str = "predict",
) -> ColumnGroupsResult:
    """Cluster ``dataset``'s input columns into named groups for the Predict form.

    Records full agent/llm telemetry. Raises :class:`ColumnGroupsError` on LLM/validation
    failure (the route maps it), ``LLMNotConfigured`` if no model is configured."""
    inputs = _input_columns(
        dataset,
        target_column=target_column,
        excluded_columns=set(excluded_columns or []),
    )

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

    system = load_prompt("column_groups", settings.agent_prompt_version)
    human = _human_prompt(dataset, inputs)
    tone = await tone_for(session, study_session_id=study_session_id)
    familiarity = await dataset_familiarity_service.familiarity_for(session, dataset_id=dataset.id)
    tone = f"{tone}\n\n{familiarity}"

    started = now_ms()
    try:
        model = structured_model(ColumnGroups)
        result: ColumnGroups = await model.ainvoke(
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
        raise ColumnGroupsError(str(exc)) from exc

    await telemetry.record_llm_call(
        agent_run_id=agent_run_id,
        model_version=llm_model_version(),
        status="completed",
        structured_output_valid=True,
        latency_ms=int(now_ms() - started),
    )

    groups = _to_groups(result, inputs=inputs)
    await telemetry.finish_agent_run(agent_run_id, status="completed", output_valid=True)
    return ColumnGroupsResult(groups=groups)
