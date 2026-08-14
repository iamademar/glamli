"""Experiment plan table: the user-confirmed experiment design (master §12, plan 08).

An ``ExperimentPlan`` row is the participant's confirmed answer to "how will we build
and judge this model?" — approved preprocessing steps, candidate model categories
(semantic ids), an evaluation method, primary/secondary metrics, the limitations, and
the plain-language rationale. The Experiment Planner agent only *proposes*; what is
persisted here is what the user confirmed.

Versioned like ``DomainSpecification``: every save inserts a new immutable row
(``version`` 1, 2, …) so an edit history can be reconstructed. "Latest" is
``max(version)`` for a ``dataset_id``.

One exception to immutability: ``confirmed`` is flipped in place by the confirm
endpoint (master §5.1). It is the single scalar the Run-stage workflow gate reads
(``_block_run`` in app/workflow/state_machine.py), so it lives as a plain boolean
column alongside the other gate/query scalars; the variable list-shaped fields are
JSONB (the same split ``DomainSpecification`` uses).
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import Boolean, DateTime, Float, ForeignKey, Integer, String, func
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class ExperimentPlan(Base):
    __tablename__ = "experiment_plans"

    id: Mapped[str] = mapped_column(String, primary_key=True)  # expplan_…_vN
    dataset_id: Mapped[str] = mapped_column(ForeignKey("datasets.id"), index=True)
    study_session_id: Mapped[str] = mapped_column(
        ForeignKey("study_sessions.id"), index=True
    )
    version: Mapped[int] = mapped_column(Integer, default=1)
    # Scalar fields the workflow gate (_block_run) / queries read directly.
    task_type: Mapped[str | None] = mapped_column(String, nullable=True)
    target_column: Mapped[str | None] = mapped_column(String, nullable=True)
    evaluation_method: Mapped[str | None] = mapped_column(String, nullable=True)
    # Evaluation parameters (Setup step-5 editor). The Experiment Planner LLM only ever
    # chooses evaluation_method; these numeric/boolean knobs are NOT part of the LLM
    # contract (glamli_contracts.ExperimentPlan) — they always start at the service
    # defaults (experiment_plan_service.DEFAULT_*) and are purely a
    # user-editable surface, same as an edited preprocessing_steps/candidate_model_ids
    # list. NULL for plans saved before this column existed; the service layer falls
    # back to those same defaults for a legacy row.
    cv_folds: Mapped[int | None] = mapped_column(Integer, nullable=True)
    split_seed: Mapped[int | None] = mapped_column(Integer, nullable=True)
    split_train_percent: Mapped[float | None] = mapped_column(Float, nullable=True)
    split_preserve_order: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    # Frozen snapshot of the planner's ORIGINAL (v1) evaluation method, mirroring
    # recommended_preprocessing_steps / recommended_model_ids — pins the step-5
    # "Recommended" pill so it doesn't drift when the user edits the method/params.
    recommended_evaluation_method: Mapped[str | None] = mapped_column(String, nullable=True)
    primary_metric: Mapped[str | None] = mapped_column(String, nullable=True)
    # Frozen snapshot of the planner's ORIGINAL (v1) primary metric, mirroring
    # recommended_evaluation_method / recommended_model_ids — pins the Setup step-4
    # metric "Recommended" pill so it doesn't drift when the user edits the metric.
    # NULL for plans saved before this column existed; the service falls back to
    # primary_metric for a legacy row.
    recommended_primary_metric: Mapped[str | None] = mapped_column(String, nullable=True)
    rationale: Mapped[str | None] = mapped_column(String, nullable=True)
    requires_user_confirmation: Mapped[bool | None] = mapped_column(Boolean, nullable=True)
    # The one intentionally-mutable column: the confirm endpoint flips it, and the
    # Run-stage gate reads it. Everything else on the row is immutable per version.
    confirmed: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # Variable list-shaped fields, stored as-is:
    excluded_columns: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    preprocessing_steps: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    # step id -> one-sentence dataset-specific "why recommended" reason (may be {}).
    preprocessing_rationale: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    # Frozen snapshot of the planner's ORIGINAL (v1) recommendation. Set once at propose
    # time and carried forward unchanged through every revision, so the Setup "Recommended"
    # pill and its "why" text stay pinned to the original proposal, not the user's edits.
    recommended_preprocessing_steps: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    recommended_preprocessing_rationale: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    candidate_model_ids: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    # Frozen snapshot of the planner's ORIGINAL (v1) candidate model ids, mirroring the
    # recommended_preprocessing_* columns: set once at propose time and carried forward
    # unchanged through every revision, so the Setup step-4 "Recommended" pill stays pinned
    # to the original proposal, not the user's model edits.
    recommended_model_ids: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    # Frozen snapshot of the planner's ORIGINAL (v1) three named model presets —
    # {presetName: [modelIds...]} / {presetName: description} — offered alongside
    # recommended_model_ids so the Setup model editor can show a preset picker. Set once
    # at propose time (or the static fallback, if the LLM's proposal was malformed) and
    # carried forward unchanged through every revision, same as recommended_model_ids.
    # NULL for plans saved before this column existed (no backfill; those degrade to a
    # custom-only editor).
    preset_model_ids: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    preset_descriptions: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    secondary_metrics: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    limitations: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
