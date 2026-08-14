"""Column descriptions orchestration (plan 07 follow-up, master §8 Stage 2, §11).

Pre-fills the Domain stage's per-column notes so a participant edits rather than writes
from scratch, and seeds the Domain welcome (the Stage 2 greeting).

The column text is NOT drafted by a dedicated agent here anymore. This service delegates
drafting to the single column-narratives agent shared with /explore
(:mod:`app.services.explore_column_narratives_service`), then flattens each narrative to
one grounded-first note (:func:`~app.services.explore_column_narratives_service.flatten_narrative`)
for the flat ``{column: note}`` cards. That agent read-through-caches the structured row
and write-saves the flattened one, so /explore and /domain share the same text and
whichever stage runs first spares the other an LLM call. The old per-stage
``column_descriptions`` agent (prompt + ``ColumnDescriptions`` contract) is no longer
invoked.

What remains stage-specific here is the **Domain welcome**: :func:`seed_domain_welcome`
persists the Stage 2 greeting as a ``chat_messages`` row (see ``DOMAIN_WELCOME_LEAD``),
independent of drafting — so a draft-cache hit (possibly written by /explore) can still
seed the greeting via ``POST /api/domain-welcome``.
"""

from __future__ import annotations

from dataclasses import dataclass

from sqlalchemy import select, text
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import ids
from app.models.agent_outputs import ChatMessage
from app.models.dataset import Dataset
from app.services import explore_column_narratives_service

# The Domain (Stage 2) welcome — the first assistant turn on /domain. Seeded here
# (the one backend call that runs once per dataset when Domain mounts) so it persists
# in the thread like the Upload welcome (study_service.UPLOAD_WELCOME_TEXT), loaded
# back by GET /api/chat-messages, instead of being re-streamed by the front end on
# every visit. This is the single source of truth for the greeting: the lead and the
# three task-type tails must NOT be reintroduced as a front-end Stage 2 intro (the
# stage-2 branch in apps/web/src/features/assistant/stageIntros.ts was removed for
# this reason). Mirror of how render_orientation_text mirrors orientationToText.
DOMAIN_WELCOME_LEAD = (
    "You're on Domain — let's pin down what kind of question you're asking, and "
    "then which column is the target (if you need one)."
)
_DOMAIN_WELCOME_TAILS = {
    "classification": (
        " Based on your file, Classification looks likely, but switch if you're "
        "after something else."
    ),
    "regression": (
        " Based on your file, Regression looks likely, but switch if you're after "
        "something else."
    ),
    "unknown": " I'm not sure yet, what are you trying to figure out?",
}


class ColumnDescriptionsError(RuntimeError):
    """The column-descriptions agent produced no valid output (LLM or validation)."""


@dataclass(frozen=True)
class ColumnDescriptionsResult:
    """The drafted notes plus the Domain-welcome outcome of one call.

    ``welcome_created`` is True only when *this* call seeded the welcome row;
    ``welcome_text`` carries it then (else None) so the route can hand it to the
    client to inject immediately — exactly once per session."""

    descriptions: dict[str, str]
    welcome_text: str | None
    welcome_created: bool


def _domain_welcome_text(dataset: Dataset) -> str:
    """The Domain welcome: the fixed lead plus a soft task-type nudge from the class
    column's type (numeric → regression, nominal → classification, else neutral).

    A conservative backend reading of the dataset, not the fuller front-end heuristic
    (which also scans names/booleans) — the tail is only a hint the user can override.
    Mirrors the three variants the removed ``stageIntros.ts`` stage-2 branch produced."""
    class_name = dataset.class_attribute
    class_type = None
    if class_name:
        for attr in dataset.attributes or []:
            if attr.get("name") == class_name:
                class_type = attr.get("type")
                break
    if class_type == "numeric":
        key = "regression"
    elif class_type == "nominal":
        key = "classification"
    else:
        key = "unknown"
    return DOMAIN_WELCOME_LEAD + _DOMAIN_WELCOME_TAILS[key]


async def _domain_welcome_exists(session: AsyncSession, study_session_id: str) -> bool:
    """True if this session already has a Domain welcome — a cheap fast path so the
    common case skips the insert. Correctness does not depend on it: the partial unique
    index ``uq_chat_messages_welcome_per_stage`` is the atomic backstop against a
    concurrent or double POST (StrictMode double-mount, retries)."""
    existing = await session.scalar(
        select(ChatMessage.id).where(
            ChatMessage.study_session_id == study_session_id,
            ChatMessage.kind == "welcome",
            ChatMessage.stage == "domain",
        )
    )
    return existing is not None


async def seed_domain_welcome(
    session: AsyncSession,
    *,
    dataset: Dataset,
    study_session_id: str,
    task_attempt_id: str | None,
    participant_code: str | None,
) -> tuple[str, bool]:
    """Seed the Domain welcome once; return ``(welcome_text, created)``.

    Public so a thin route can seed the welcome WITHOUT running the descriptions
    agent — needed now that /domain can enter on a draft-cache hit (the draft may
    have been written by /explore), where the descriptions LLM never runs and so
    can't be relied on to seed the greeting.

    ``created`` is True only when THIS call inserted the row, so the caller injects the
    bubble client-side exactly once. Uses ``INSERT ... ON CONFLICT DO NOTHING`` against
    the partial unique index so a concurrent or double POST (React StrictMode fires the
    request twice in dev) is a silent no-op — never an IntegrityError that would poison
    the request's transaction and surface as a 500. The pre-check is just a fast path."""
    welcome_text = _domain_welcome_text(dataset)
    if await _domain_welcome_exists(session, study_session_id):
        return welcome_text, False
    stmt = (
        pg_insert(ChatMessage)
        .values(
            id=ids.new_chat_message_id(),
            study_session_id=study_session_id,
            task_attempt_id=task_attempt_id,
            participant_code=participant_code,
            role="assistant",
            stage="domain",
            agent_role="domain_welcome",
            kind="welcome",
            content=welcome_text,
        )
        # Match the partial unique index uq_chat_messages_welcome_per_stage.
        .on_conflict_do_nothing(
            index_elements=["study_session_id", "stage"],
            index_where=text("kind = 'welcome'"),
        )
        .returning(ChatMessage.id)
    )
    result = await session.execute(stmt)
    await session.commit()
    # A row is returned only when this call inserted; a conflict returns nothing.
    return welcome_text, len(result.fetchall()) == 1


async def generate_descriptions(
    session: AsyncSession,
    *,
    dataset: Dataset,
    study_session_id: str,
    task_attempt_id: str | None = None,
    participant_code: str | None = None,
    stage: str = "domain",
) -> ColumnDescriptionsResult:
    """Draft one note per column for ``dataset`` (keyed by column name) and seed the
    Domain welcome.

    Seeds the Domain welcome as one ``chat_messages`` row on first call (the fire-once
    greeting that persists in the thread like the Upload welcome) and reports whether this
    call created it. The notes are produced by delegating to the shared column-narratives
    agent and flattening grounded-first — no dedicated descriptions LLM. Raises
    :class:`ColumnDescriptionsError` on drafting/validation failure (the route maps it),
    ``LLMNotConfigured`` if no model is configured (propagated from the narratives agent)."""
    # Seed the Domain welcome BEFORE drafting (and commit it) so the greeting persists
    # even if drafting later fails — mirroring how the Upload welcome is seeded
    # independent of any later work. Idempotent (unique index).
    welcome_text, welcome_created = await seed_domain_welcome(
        session,
        dataset=dataset,
        study_session_id=study_session_id,
        task_attempt_id=task_attempt_id,
        participant_code=participant_code,
    )

    # The column text itself is drafted by the SINGLE column-narratives agent shared with
    # /explore — no separate descriptions LLM. generate_narratives read-through-caches the
    # structured row AND write-saves the flattened {column: note} row this stage reads, so
    # a later /explore visit is instant and /domain never runs a second agent. We flatten
    # grounded-first (fact only; theorized backstop) for the flat note the cards show.
    try:
        narratives = await explore_column_narratives_service.generate_narratives(
            session,
            dataset=dataset,
            study_session_id=study_session_id,
            task_attempt_id=task_attempt_id,
            participant_code=participant_code,
            stage=stage,
        )
    except explore_column_narratives_service.ExploreColumnNarrativesError as exc:
        raise ColumnDescriptionsError(str(exc)) from exc

    descriptions = {
        col: explore_column_narratives_service.flatten_narrative(entry)
        for col, entry in narratives.items()
    }
    return ColumnDescriptionsResult(
        descriptions=descriptions,
        # Only hand the text to the client when this call created it (so it injects the
        # bubble once); otherwise it already lives in the loaded transcript.
        welcome_text=welcome_text if welcome_created else None,
        welcome_created=welcome_created,
    )
