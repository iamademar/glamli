"""SPUR-style offline satisfaction evaluator (master §5.9; plan 04 §8).

A fixed, frozen-rubric evaluator that scores a completed task transcript for
satisfaction signals. It is a *secondary behavioural proxy* — direct participant
ratings are primary (master §5.9) — and it runs **offline, after** the task, so it
can never alter the live interaction.

Three guarantees the study depends on:

- **Non-blocking.** :func:`safe_evaluate` never raises; an evaluator failure
  returns ``None`` and the task still completes (master §5.9; §18 "evaluator
  failure does not block task completion").
- **Real evidence only.** Every ``evidence_message_ids`` entry must reference a
  message id that exists in the scored transcript; :func:`validate_evidence` drops
  fabricated ids so the assessment cannot cite messages that were not there.
- **Reproducible.** The rubric and evaluator-prompt versions are frozen and stamped
  onto the result (master §19).

The starter rubric below is a placeholder structure. Per master §5.9 the *final*
rubric is derived from labelled pilot conversations before the main study; this
gives a valid, versioned shape to build and test against until then.
"""

from __future__ import annotations

import logging
from dataclasses import dataclass

from glamli_contracts import SatisfactionAssessment

from app.agents.llm import llm_model_version, structured_model
from app.agents.prompts import load_prompt
from app.config import settings

logger = logging.getLogger(__name__)


@dataclass(frozen=True)
class TranscriptMessage:
    """One ordered transcript turn, identified for evidence references."""

    message_id: str
    role: str  # "user" | "assistant"
    content: str


@dataclass(frozen=True)
class RubricItem:
    """One rubric signal (master §5.9)."""

    rubric_id: str
    description: str


# Starter rubric — a valid, versioned shape; the frozen study rubric is derived
# from pilot data (master §5.9). Ten positive + ten negative gives the −100..100
# range of the cited SPUR work.
POSITIVE_RUBRIC: tuple[RubricItem, ...] = (
    RubricItem("pos_understood", "The assistant correctly understood the request."),
    RubricItem("pos_appropriate_level", "Explanation matched the user's level."),
    RubricItem("pos_actionable", "The user got a clear, actionable next step."),
    RubricItem("pos_progress", "The interaction made visible progress on the task."),
    RubricItem("pos_clarified_well", "A clarification resolved confusion efficiently."),
    RubricItem("pos_evidence_grounded", "Claims were grounded in the real data/results."),
    RubricItem("pos_limitations_honest", "Limitations/uncertainty were stated honestly."),
    RubricItem("pos_recovered", "A problem was recovered from smoothly."),
    RubricItem("pos_user_satisfied_signal", "The user expressed satisfaction."),
    RubricItem("pos_efficient", "The task was completed without needless friction."),
)

NEGATIVE_RUBRIC: tuple[RubricItem, ...] = (
    RubricItem("neg_misunderstood", "The assistant misunderstood the request."),
    RubricItem("neg_level_mismatch", "Explanation level mismatched the user."),
    RubricItem("neg_repeated_reformulation", "The user had to reformulate repeatedly."),
    RubricItem("neg_confused_next_step", "The user was confused about what to do next."),
    RubricItem("neg_unsupported_claim", "An unsupported or overconfident claim was made."),
    RubricItem("neg_ignored_user", "The assistant ignored a user point or question."),
    RubricItem("neg_stuck", "The interaction got stuck without progress."),
    RubricItem("neg_jargon", "Unexplained jargon hindered understanding."),
    RubricItem("neg_user_frustration_signal", "The user expressed frustration."),
    RubricItem("neg_error_unrecovered", "An error was left unresolved."),
)


def _format_transcript(messages: list[TranscriptMessage]) -> str:
    return "\n".join(
        f"[{m.message_id}] {m.role}: {m.content}" for m in messages
    )


def _format_rubric() -> str:
    pos = "\n".join(f"- {i.rubric_id}: {i.description}" for i in POSITIVE_RUBRIC)
    neg = "\n".join(f"- {i.rubric_id}: {i.description}" for i in NEGATIVE_RUBRIC)
    return f"Positive items:\n{pos}\n\nNegative items:\n{neg}"


def validate_evidence(
    assessment: SatisfactionAssessment, valid_message_ids: set[str]
) -> SatisfactionAssessment:
    """Drop any ``evidence_message_ids`` that are not real transcript ids.

    Returns a copy whose every cited id exists in ``valid_message_ids`` (master
    §5.9: "item evidence references real chat_messages ids only"). Fabricated ids
    are removed rather than the whole item, so a present item with one bad id keeps
    its valid evidence.
    """

    def _clean(items):
        cleaned = []
        for item in items:
            good = [mid for mid in item.evidence_message_ids if mid in valid_message_ids]
            cleaned.append(item.model_copy(update={"evidence_message_ids": good}))
        return cleaned

    return assessment.model_copy(
        update={
            "positive_items": _clean(assessment.positive_items),
            "negative_items": _clean(assessment.negative_items),
        }
    )


def recompute_totals(assessment: SatisfactionAssessment) -> SatisfactionAssessment:
    """Recompute the totals and SAT from item impacts, deterministically.

    The model returns per-item impacts; we compute the aggregates ourselves so the
    arithmetic is trustworthy and reproducible (SAT = positive − negative;
    master §5.9), not whatever the model summed."""
    pos = sum(i.impact for i in assessment.positive_items if i.present)
    neg = sum(i.impact for i in assessment.negative_items if i.present)
    return assessment.model_copy(
        update={"positive_total": pos, "negative_total": neg, "sat_score": pos - neg}
    )


async def evaluate(messages: list[TranscriptMessage]) -> SatisfactionAssessment:
    """Score ``messages`` with the frozen rubric; return a validated assessment.

    Raises on LLM/validation failure — use :func:`safe_evaluate` in the request
    path so a failure never blocks task completion."""
    system = load_prompt("satisfaction", settings.satisfaction_evaluator_prompt_version)
    human = (
        f"{_format_rubric()}\n\nTask transcript (in order):\n"
        f"{_format_transcript(messages)}\n\n"
        f"Score every rubric item. rubric_version={settings.satisfaction_rubric_version}."
    )
    model = structured_model(SatisfactionAssessment)
    result: SatisfactionAssessment = await model.ainvoke(
        [("system", system), ("human", human)]
    )

    valid_ids = {m.message_id for m in messages}
    result = validate_evidence(result, valid_ids)
    result = recompute_totals(result)
    # Stamp frozen versions (master §19) rather than trusting the model.
    return result.model_copy(
        update={
            "rubric_version": settings.satisfaction_rubric_version,
            "evaluator_prompt_version": settings.satisfaction_evaluator_prompt_version,
            "evaluator_model_version": llm_model_version(),
        }
    )


async def safe_evaluate(
    messages: list[TranscriptMessage],
) -> SatisfactionAssessment | None:
    """Evaluate, but never raise: return ``None`` on any failure.

    This is the request-path entry point. The SPUR score is secondary and offline
    (master §5.9), so an evaluator error must not block task completion — it is
    logged and the task proceeds. The failure should also be recorded as
    ``satisfaction.evaluation_failed`` by the caller."""
    try:
        return await evaluate(messages)
    except Exception:
        logger.warning("satisfaction evaluation failed; task completion unaffected",
                       exc_info=True)
        return None
