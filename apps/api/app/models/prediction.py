"""Predict-stage tables: single-case predictions and trust-calibration probes
(master §5.6, §8 Stage 5, §12, plan 10).

A ``Prediction`` records one participant-submitted case scored against the *real*
selected model of a completed run, or another candidate from its leaderboard the
participant chose instead (``model_id``, nullable — null means the run's selected
model was used). ``inputs`` is the raw field map the participant entered; the
executor's model already bakes the approved preprocessing (a WEKA
``FilteredClassifier``), so the same transformation used at training time is applied
at prediction time — the row never re-derives preprocessing itself.

``predicted_class`` holds the argmax label (nominal) or the stringified numeric
value; ``distribution`` is the per-class probability map (nominal only), and
``confidence`` is its max — the *real* trust signal that replaces the mocked
``0.7 + random`` of the prototype. ``explanation`` is the validated
``glamli_contracts.UserExplanation`` produced by the Results Explainer for this
prediction (evidence vs. interpretation, no causal/guarantee claims). ``signals`` and
``flip_hints`` carry the deterministic per-prediction evidence the Predict page shows
alongside that narrative — derived from the run's ``feature_attention`` and, for the
hints, verified by re-scoring perturbed rows (see ``services/prediction_signals``).

A ``ConfidenceProbe`` captures the participant's trust-calibration response (the
confidence question) and their chosen action (the action question), master §8
Stage 5. Recording one unlocks the Predict→Complete gate (master §5.1).
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import DateTime, Float, ForeignKey, String, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class Prediction(Base):
    __tablename__ = "predictions"

    id: Mapped[str] = mapped_column(String, primary_key=True)  # pred_…
    study_session_id: Mapped[str] = mapped_column(
        ForeignKey("study_sessions.id"), index=True
    )
    model_run_id: Mapped[str] = mapped_column(ForeignKey("model_runs.id"), index=True)
    # The candidate's semantic id (CandidateResult.model_id) that produced this
    # prediction; null means the run's selected/best model was used (the default).
    # Not a foreign key — it's a semantic label scoped to the run, same as
    # CandidateResult.model_id itself.
    model_id: Mapped[str | None] = mapped_column(String, nullable=True)
    dataset_id: Mapped[str] = mapped_column(ForeignKey("datasets.id"), index=True)

    # The raw field map submitted (attribute name → value), before any preprocessing —
    # the model applies the same filters internally.
    inputs: Mapped[dict] = mapped_column(JSONB)

    # Nominal → argmax label; numeric → stringified value. Both stored as text so the
    # wire shape is uniform.
    predicted_class: Mapped[str | None] = mapped_column(String, nullable=True)
    predicted_value: Mapped[float | None] = mapped_column(Float, nullable=True)

    # Per-class probabilities (nominal only) and their max — the real confidence.
    distribution: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    confidence: Mapped[float | None] = mapped_column(Float, nullable=True)

    # The validated glamli_contracts.UserExplanation for this prediction.
    explanation: Mapped[dict | None] = mapped_column(JSONB, nullable=True)

    # Deterministic per-prediction evidence (Predict page redesign), both stored
    # verbatim in their camelCase wire shape like ModelReport.feature_attention:
    # a list of glamli_contracts.PredictionSignal (the training patterns this row's
    # values line up with) and a list of FlipHint (single-cell changes WEKA confirmed
    # produce a different label). Nullable — None on rows predating the feature, and
    # on runs whose feature_attention was never derived.
    signals: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    flip_hints: Mapped[list | None] = mapped_column(JSONB, nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class ConfidenceProbe(Base):
    __tablename__ = "confidence_probes"

    id: Mapped[str] = mapped_column(String, primary_key=True)  # cprobe_…
    study_session_id: Mapped[str] = mapped_column(
        ForeignKey("study_sessions.id"), index=True
    )
    # The prediction the participant is responding to; nullable so a probe can be
    # recorded against the stage generally if a prediction row is not supplied.
    prediction_id: Mapped[str | None] = mapped_column(
        ForeignKey("predictions.id"), nullable=True, index=True
    )

    # The trust-calibration answer (the confidence question) and the chosen action
    # (the action question). Stored as text so the study can evolve the scale/options
    # without a migration.
    confidence_rating: Mapped[str] = mapped_column(String)
    action_choice: Mapped[str | None] = mapped_column(String, nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
