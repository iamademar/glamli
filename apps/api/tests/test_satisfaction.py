"""SPUR-style satisfaction evaluator tests (master §5.9; plan 04 §8).

No live LLM: the evaluator call is mocked. Cover deterministic total recomputation,
evidence-id validation (no fabricated ids survive), version stamping, and the
non-blocking failure guarantee.
"""

from __future__ import annotations

from glamli_contracts import RubricItemScore, SatisfactionAssessment

from app.agents import satisfaction
from app.agents.satisfaction import (
    TranscriptMessage,
    evaluate,
    recompute_totals,
    safe_evaluate,
    validate_evidence,
)
from app.config import settings


def _transcript() -> list[TranscriptMessage]:
    return [
        TranscriptMessage("m1", "user", "How do I read this dataset?"),
        TranscriptMessage("m2", "assistant", "Each row is a customer; here's why…"),
        TranscriptMessage("m3", "user", "Great, that's clear."),
    ]


def _assessment(*, pos, neg, valid_ids=("m1", "m2", "m3")) -> SatisfactionAssessment:
    return SatisfactionAssessment(
        positive_items=[
            RubricItemScore(
                rubric_id="pos_understood",
                present=True,
                impact=pos,
                evidence_message_ids=list(valid_ids),
            )
        ],
        negative_items=[
            RubricItemScore(
                rubric_id="neg_misunderstood",
                present=neg > 0,
                impact=neg,
                evidence_message_ids=[],
            )
        ],
        positive_total=0,  # deliberately wrong; recompute must fix
        negative_total=0,
        sat_score=999,
        rubric_version="x",
        evaluator_prompt_version="x",
        evaluator_model_version="x",
    )


class _FakeStructured:
    def __init__(self, assessment):
        self._assessment = assessment

    async def ainvoke(self, _messages):
        return self._assessment


# --- Deterministic scoring ----------------------------------------------------

def test_recompute_totals_is_authoritative():
    a = _assessment(pos=7, neg=3)
    out = recompute_totals(a)
    assert out.positive_total == 7
    assert out.negative_total == 3
    assert out.sat_score == 4  # 7 - 3, not the bogus 999


def test_recompute_ignores_absent_items():
    a = _assessment(pos=5, neg=0)  # negative item present=False
    out = recompute_totals(a)
    assert out.negative_total == 0
    assert out.sat_score == 5


# --- Evidence validation (master §5.9) ---------------------------------------

def test_fabricated_evidence_ids_are_dropped():
    a = _assessment(pos=6, neg=0, valid_ids=("m1", "ghost_id", "m2"))
    out = validate_evidence(a, {"m1", "m2", "m3"})
    ids = out.positive_items[0].evidence_message_ids
    assert "ghost_id" not in ids
    assert ids == ["m1", "m2"]  # order preserved, only the fake removed


# --- Full evaluate() contract -------------------------------------------------

async def test_evaluate_stamps_frozen_versions_and_real_evidence(monkeypatch):
    raw = _assessment(pos=8, neg=2, valid_ids=("m1", "nope"))
    monkeypatch.setattr(
        satisfaction, "structured_model", lambda schema: _FakeStructured(raw)
    )
    out = await evaluate(_transcript())
    assert out.sat_score == 6  # recomputed
    assert "nope" not in out.positive_items[0].evidence_message_ids
    assert out.rubric_version == settings.satisfaction_rubric_version
    assert out.evaluator_prompt_version == settings.satisfaction_evaluator_prompt_version


# --- Non-blocking failure (master §5.9, §18) ---------------------------------

async def test_safe_evaluate_returns_none_on_failure(monkeypatch):
    def _boom(_schema):
        raise RuntimeError("LLM down")

    monkeypatch.setattr(satisfaction, "structured_model", _boom)
    # Must not raise — task completion is unaffected by evaluator failure.
    assert await safe_evaluate(_transcript()) is None


async def test_safe_evaluate_returns_assessment_on_success(monkeypatch):
    raw = _assessment(pos=4, neg=1)
    monkeypatch.setattr(
        satisfaction, "structured_model", lambda schema: _FakeStructured(raw)
    )
    out = await safe_evaluate(_transcript())
    assert out is not None
    assert out.sat_score == 3
