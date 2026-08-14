"""EDA Checklist orchestration (master §5.3, §11).

The first research-facing agent. The moment a dataset is uploaded it presents the
four questions of exploratory data analysis as a checklist card: what's in the data,
whether it can be trusted, what each field looks like, and how the fields connect.
It replaces the prose Dataset Orientation narration with a structured card the chat
panel renders with live check-off state and links into the Explore surfaces.

Same **pre-fetch + single structured call** design as the agent it replaces:

1. Pre-fetch verified facts from WEKA through the read-only allowlisted tools
   (the per-attribute summary stored at upload + a histogram of the class column),
   each logged as a ``tool_calls`` row. Every tool name is asserted against the
   EDA Checklist allowlist before it runs (master §5.3, §10.1).
2. Feed those verified facts (NOT raw dataset rows — master §16) plus the fixed
   beginner tone into a single ``structured_model(EdaChecklistFacts)`` call. The
   LLM fills **interpretive slots only** (row meaning, likely target, special
   values, ambiguous fields); every count on the card (records, fields, missing
   values) is composed here from the stored profile, so the model cannot
   contradict the real numbers.

Unlike the orientation, an LLM failure does not silence the card: the checklist
drives the whole EDA flow, so on any LLM/validation error the failed telemetry is
recorded exactly as before and the checklist is composed from deterministic facts
alone. Only WEKA pre-fetch transport errors still bubble (the route maps them).

Privacy: the agent context is the dataset *schema + verified summary + class
distribution*, never raw rows. The agent telemetry rows store no prompt/output text
(that goes to ``chat_messages``).
"""

from __future__ import annotations

from glamli_contracts import EdaChecklist, EdaChecklistFacts, EdaChecklistItem
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.llm import LLMNotConfigured, llm_model_version, structured_model
from app.agents.prompts import load_prompt, register_prompt_version
from app.agents.roles import AgentRole
from app.agents.telemetry import AgentTelemetry, CorrelationContext, now_ms
from app.agents.tone import tone_for
from app.config import settings
from app.core import ids
from app.models.agent_outputs import ChatMessage
from app.models.dataset import Dataset
from app.schemas.agents import EdaChecklistOut
from app.services import dataset_familiarity_service, weka_facts

# Cap each LLM-provided list — a novice should not be flooded with caveats.
_MAX_LLM_LINES = 3

# Fixed product copy for the four questions. The question text lives here (not in
# the prompt or the frontend) so the persisted card and the rendered card agree.
_Q_CONTENTS = "What information is in the dataset?"
_Q_TRUST = "Is the data quality good?"
_Q_FIELDS = "What does each column look like?"
_Q_RELATIONSHIPS = "How are the columns connected?"

# Lead-in for the two answerable questions (Q1/Q2). The deterministic fact lines
# below it are phrased as sentence fragments so they read as items the user can
# tick off ("checking whether: there are …, the result field is …"). LLM-authored
# lines keep their own full-sentence grammar and simply follow the fragments.
_CHECK_LEAD_IN = "You can answer by checking whether:"

_FIELDS_FACT = (
    "You can answer by checking whether each column's values look the way you'd "
    "expect — no odd ranges or surprise categories."
)


def _relationships_fact(target: str | None) -> str:
    """Q4's prompt — names the real target column when one was detected, else
    falls back to generic wording (never asserts a relationship the system has
    not verified; it only tells the user what to look for)."""
    if target:
        return (
            f"You can answer by checking which columns move together with "
            f"`{target}` — those are your strongest predictors."
        )
    return (
        "You can answer by checking which columns move together with the target "
        "you want to predict — those are your strongest predictors."
    )


def _facts_prompt(facts: dict) -> str:
    """Render the verified facts as the human turn, plus the checklist task ask."""
    return "\n".join(
        [
            weka_facts.facts_prompt(facts),
            "",
            "Fill in the EDA checklist facts for this dataset: what one row appears "
            "to represent, which column (if any) someone would most plausibly want "
            "to predict, any sentinel/special values that could be misread as real "
            "measurements, and any columns whose meaning needs the user's domain "
            "knowledge. Use only column names listed above, and never state row, "
            "column, or missing-value counts — the system reports those itself.",
        ]
    )


def _validated_target(llm_facts: EdaChecklistFacts | None, dataset: Dataset) -> str | None:
    """The likely-target column, defended against hallucination.

    The LLM's pick is kept only if it names a real column (the column-validation
    analog of the old orientation's ``_filter_to_real_columns``); otherwise fall
    back to WEKA's detected class attribute, else nothing."""
    valid_names = {a.get("name") for a in (dataset.attributes or [])}
    if llm_facts and llm_facts.likely_target in valid_names:
        return llm_facts.likely_target
    return dataset.class_attribute


def _missing_fact(dataset: Dataset) -> tuple[str, int]:
    """A deterministic missing-values line computed from the stored profile.

    Phrased as a sentence fragment so it reads as an item under Q2's
    "You can answer by checking whether:" lead-in."""
    per_col = [
        (a.get("name"), int(a.get("missing") or 0))
        for a in (dataset.summary or [])
        if isinstance(a, dict)
    ]
    offenders = sorted((p for p in per_col if p[1] > 0), key=lambda p: -p[1])
    total = sum(m for _, m in offenders)
    if total == 0:
        return "there are no missing values", 0
    if len(offenders) == 1:
        return f"the {total:,} missing values in `{offenders[0][0]}` are expected", total
    top = ", ".join(f"`{name}`" for name, _ in offenders[:3])
    return (
        f"the {total:,} missing values across {len(offenders)} columns "
        f"(mostly {top}) are expected",
        total,
    )


def compose_checklist(dataset: Dataset, llm_facts: EdaChecklistFacts | None) -> EdaChecklist:
    """Compose the card from deterministic profile facts + validated LLM insights.

    ``llm_facts=None`` is the LLM-failure fallback: the card still shows the real
    counts and missing summary, just without the interpretive lines."""
    file_name = dataset.original_filename or dataset.weka_name

    # Q1 leads with the "checking whether:" prompt; the deterministic lines that
    # follow are fragments so they read as items under it. The LLM's row_meaning
    # keeps its own sentence grammar and simply follows.
    contents_facts: list[str] = [_CHECK_LEAD_IN]
    if dataset.num_instances is not None and dataset.num_attributes is not None:
        contents_facts.append(
            f"there are {dataset.num_instances:,} rows and "
            f"{dataset.num_attributes} columns"
        )
    if llm_facts and llm_facts.row_meaning:
        contents_facts.append(llm_facts.row_meaning)
    target = _validated_target(llm_facts, dataset)
    if target:
        contents_facts.append(f"the target column is `{target}`")

    missing_line, total_missing = _missing_fact(dataset)
    special = (llm_facts.special_values if llm_facts else [])[:_MAX_LLM_LINES]
    ambiguous = (
        llm_facts.fields_needing_interpretation if llm_facts else []
    )[:_MAX_LLM_LINES]
    # Q2 mirrors Q1: the lead-in, then the deterministic missing-values fragment,
    # then any LLM caveats (which keep their own full-sentence phrasing).
    trust_facts = [_CHECK_LEAD_IN, missing_line, *special, *ambiguous]

    return EdaChecklist(
        dataset_id=dataset.id,
        file_name=file_name,
        intro=(
            "Before building a model, the first step is to understand your data. "
            f"See if you can answer these four questions about `{file_name}`:"
        ),
        items=[
            EdaChecklistItem(
                key="contents",
                question=_Q_CONTENTS,
                facts=contents_facts,
                link="overview",
            ),
            EdaChecklistItem(
                key="trust",
                question=_Q_TRUST,
                facts=trust_facts,
                attention=total_missing > 0 or bool(special) or bool(ambiguous),
                link="preview",
            ),
            EdaChecklistItem(
                key="fields",
                question=_Q_FIELDS,
                facts=[_FIELDS_FACT],
                link="visualization",
            ),
            EdaChecklistItem(
                key="relationships",
                question=_Q_RELATIONSHIPS,
                facts=[_relationships_fact(target)],
                link="technical",
            ),
        ],
    )


async def build_checklist(
    session: AsyncSession,
    *,
    dataset: Dataset,
    study_session_id: str,
    task_attempt_id: str | None = None,
    participant_code: str | None = None,
    stage: str = "upload",
) -> tuple[ChatMessage, EdaChecklist]:
    """Run the EDA Checklist agent over a real dataset; return (message, checklist).

    Persists one ``chat_messages`` row (``kind="eda_checklist"``, content = the
    camelCase wire JSON, so the POST response and history rehydrate share one parse
    path) and full agent/llm/tool telemetry. Never raises on LLM failure — the
    failed run is recorded and the card falls back to deterministic facts. Only
    ``weka_mcp.WekaMcpError`` bubbles for pre-fetch transport failures."""
    ctx = CorrelationContext(
        participant_code=participant_code,
        study_session_id=study_session_id,
        task_attempt_id=task_attempt_id,
        agent_role=AgentRole.EDA_CHECKLIST.value,
        stage=stage,
    )
    telemetry = AgentTelemetry(session, ctx)
    await register_prompt_version(session, settings.agent_prompt_version)
    agent_run_id = await telemetry.start_agent_run(
        prompt_version=settings.agent_prompt_version
    )

    facts = await weka_facts.prefetch_facts(
        session, telemetry, agent_run_id, dataset, role=AgentRole.EDA_CHECKLIST
    )

    system = load_prompt("eda_checklist", settings.agent_prompt_version)
    tone = await tone_for(session, study_session_id=study_session_id)
    familiarity = await dataset_familiarity_service.familiarity_for(session, dataset_id=dataset.id)
    tone = f"{tone}\n\n{familiarity}"

    llm_facts: EdaChecklistFacts | None = None
    run_finished = False
    started = now_ms()
    try:
        model = structured_model(EdaChecklistFacts)
        llm_facts = await model.ainvoke(
            [
                ("system", system),
                ("system", tone),
                ("human", _facts_prompt(facts)),
            ]
        )
    except LLMNotConfigured:
        await telemetry.finish_agent_run(
            agent_run_id, status="failed", error_code="LLMNotConfigured"
        )
        run_finished = True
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
        run_finished = True
    else:
        await telemetry.record_llm_call(
            agent_run_id=agent_run_id,
            model_version=llm_model_version(),
            status="completed",
            structured_output_valid=True,
            latency_ms=int(now_ms() - started),
        )

    checklist = compose_checklist(dataset, llm_facts)

    # Record the card in the consented transcript store. The content is the exact
    # camelCase wire JSON the endpoint returns, so rehydrate parses the same shape.
    message = ChatMessage(
        id=ids.new_chat_message_id(),
        study_session_id=study_session_id,
        task_attempt_id=task_attempt_id,
        participant_code=participant_code,
        role="assistant",
        stage=stage,
        agent_role=AgentRole.EDA_CHECKLIST.value,
        kind="eda_checklist",
        content=EdaChecklistOut.from_contract(checklist).model_dump_json(by_alias=True),
    )
    session.add(message)
    await session.commit()
    await session.refresh(message)  # created_at is a server default

    if not run_finished:
        await telemetry.finish_agent_run(agent_run_id, status="completed", output_valid=True)
    return message, checklist
