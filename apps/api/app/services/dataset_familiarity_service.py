"""Dataset familiarity persistence (Upload stage, deliberately simplified
re-entry of the withdrawn master §5.8 ``domain_familiarity`` concept — see
app/models/dataset_familiarity.py).

Deterministic, NO LLM: purely user-entered state. Unlike
``domain_spec_service``, :func:`save` upserts a single row per ``dataset_id``
in place rather than inserting a new version — familiarity is live "current
state", not an audited decision history.
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.tone import with_untrusted_note
from app.core import ids
from app.models.dataset import Dataset
from app.models.dataset_familiarity import DatasetFamiliarity
from app.schemas.domain_familiarity import DatasetFamiliarityRequest


async def get_latest(session: AsyncSession, dataset_id: str) -> DatasetFamiliarity | None:
    return await session.scalar(
        select(DatasetFamiliarity).where(DatasetFamiliarity.dataset_id == dataset_id)
    )


# Mirrors app/agents/tone.py's TONE_BY_EXPERTISE shape: a static per-value
# explanation-tone fragment, folded into the same system tone message so
# agents narrating about a dataset account for how well the user says they
# know THIS dataset, not just their general ml_expertise.
FAMILIARITY_TONE: dict[str, str] = {
    "unfamiliar": (
        "The user says they are not familiar with this dataset — define terms in "
        "plain language and don't assume they know what the columns mean."
    ),
    "somewhat_familiar": (
        "The user says they know some of this dataset but want help with unclear "
        "terms — clarify anything domain-specific or ambiguous."
    ),
    "familiar": (
        "The user says they understand most of this dataset's columns — skip basic "
        "definitions and focus on what's genuinely useful to point out."
    ),
}

# Row absence (familiarity not yet answered) defaults to the most cautious
# tone — over-explain rather than assume familiarity we don't have evidence for.
DEFAULT_FAMILIARITY_TONE = FAMILIARITY_TONE["unfamiliar"]

# Labels the optional free-text note for `with_untrusted_note`'s fence. Says
# "THIS dataset" so the model doesn't confuse it with the participant's general
# ML-background note, which arrives in the same prompt via `tone_for`.
_NOTE_PREAMBLE = "The participant described their familiarity with THIS dataset below."


async def familiarity_for(session: AsyncSession, *, dataset_id: str) -> str:
    """The dataset-familiarity tone fragment for ``dataset_id``.

    Falls back to :data:`DEFAULT_FAMILIARITY_TONE` if no row exists yet (the
    user hasn't answered the familiarity modal) — narration must never fail
    because familiarity couldn't be looked up, same contract as ``tone_for``.

    When the user supplied the optional free-text note in the modal, it is
    appended as fenced, untrusted context (see
    :func:`app.agents.tone.with_untrusted_note`) to refine depth within the
    static per-level fragment.
    """
    row = await get_latest(session, dataset_id)
    tone = FAMILIARITY_TONE.get(
        row.overall_familiarity if row else "", DEFAULT_FAMILIARITY_TONE
    )
    return with_untrusted_note(
        tone, row.familiarity_note if row else None, preamble=_NOTE_PREAMBLE
    )


def _clean_note(note: str | None) -> str | None:
    """Trim an optional free-text note; empty/whitespace becomes NULL.

    Mirrors ``auth_service._clean_note`` — duplicated rather than imported so
    this service doesn't reach into another service's private helper for five
    lines of string handling.
    """
    if note is None:
        return None
    trimmed = note.strip()
    return trimmed or None


async def save(
    session: AsyncSession,
    *,
    dataset: Dataset,
    body: DatasetFamiliarityRequest,
) -> DatasetFamiliarity:
    """Upsert the familiarity row for ``dataset`` with what the user confirmed —
    updates the existing row or inserts one; one row per dataset, never a new
    version.

    A request that omits ``familiarity_note`` *clears* any stored note rather
    than preserving it: the modal always submits the level and the note
    together, and this row is live current state, not a save-history.
    """
    existing = await get_latest(session, dataset.id)
    if existing is not None:
        existing.study_session_id = body.study_session_id
        existing.overall_familiarity = body.overall_familiarity
        existing.familiarity_note = _clean_note(body.familiarity_note)
        row = existing
    else:
        row = DatasetFamiliarity(
            id=ids.new_dataset_familiarity_id(),
            dataset_id=dataset.id,
            study_session_id=body.study_session_id,
            overall_familiarity=body.overall_familiarity,
            familiarity_note=_clean_note(body.familiarity_note),
        )
        session.add(row)

    await session.commit()
    await session.refresh(row)
    return row


def to_response(row: DatasetFamiliarity) -> dict:
    return {
        "dataset_id": row.dataset_id,
        "overall_familiarity": row.overall_familiarity,
        "familiarity_note": row.familiarity_note,
    }
