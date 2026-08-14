"""Model-run tables: the deterministic experiment execution record (master §12, §14, plan 09).

A ``ModelRun`` is created ``queued`` by ``POST /api/model-runs`` and claimed by the
separate model-runner worker (``python -m app.worker``) with ``FOR UPDATE SKIP
LOCKED``. The worker drives the deterministic executor (app/services/executor.py)
and writes ``status``/``stage`` as it progresses through the named states the Run
stage streams over SSE. Unlike the LLM agents, nothing here is model-controlled —
the row is an immutable audit of a reproducible WEKA experiment.

``status`` uses the master §8 Stage 4 state names verbatim so the same string flows
DB → SSE → the frontend rail:

    queued, validating, preparing_data, training_baseline, training_candidates,
    evaluating, running_diagnostics, selecting_model, generating_explanation,
    completed, failed, cancelled

Job-claiming columns (``claimed_at``/``heartbeat_at``/``timeout_at``) let a
restarted worker reclaim runs whose owner died mid-flight (master §14 restart
safety). ``idempotency_key`` is unique-per-session so a duplicate ``POST`` returns
the existing run rather than starting a second experiment.

``candidate_results`` records *every* trained candidate including failures — the
executor must never hide an unsuccessful model (master §5.5). ``model_reports`` is
the single verified ``ModelReport`` (glamli_contracts) handed to the Results
Explainer in plan 10.
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    Boolean,
    DateTime,
    Float,
    ForeignKey,
    Integer,
    String,
    UniqueConstraint,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base

#: Terminal statuses — a run in one of these is never claimed or re-run.
TERMINAL_STATUSES: frozenset[str] = frozenset({"completed", "failed", "cancelled"})

#: The queued entry status a POST creates; the worker claims from here.
INITIAL_STATUS = "queued"


class ModelRun(Base):
    __tablename__ = "model_runs"
    __table_args__ = (
        # Idempotency is scoped per session: the same key from the same session
        # returns the existing run instead of starting a duplicate experiment.
        UniqueConstraint(
            "study_session_id",
            "idempotency_key",
            name="uq_model_runs_study_session_id_idempotency_key",
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True)  # modelrun_…
    experiment_plan_id: Mapped[str] = mapped_column(
        ForeignKey("experiment_plans.id"), index=True
    )
    dataset_id: Mapped[str] = mapped_column(ForeignKey("datasets.id"), index=True)
    study_session_id: Mapped[str] = mapped_column(
        ForeignKey("study_sessions.id"), index=True
    )
    # Optional correlation to the study structure (master §10.4); populated when a
    # run happens inside a task attempt, null in the bare compose flow.
    condition_run_id: Mapped[str | None] = mapped_column(
        ForeignKey("condition_runs.id"), nullable=True, index=True
    )
    task_attempt_id: Mapped[str | None] = mapped_column(
        ForeignKey("task_attempts.id"), nullable=True, index=True
    )

    # Named lifecycle state (see module docstring); ``stage`` mirrors ``status`` for
    # non-terminal runs and is the value the SSE stream reports as the current step.
    status: Mapped[str] = mapped_column(String, default=INITIAL_STATUS, index=True)
    stage: Mapped[str | None] = mapped_column(String, nullable=True)

    # Idempotency: nullable so callers may omit it; unique per session when present.
    idempotency_key: Mapped[str | None] = mapped_column(String, nullable=True)

    # Job-claiming / liveness (master §14). A queued run has claimed_at IS NULL;
    # the worker sets these on claim and refreshes heartbeat_at while executing.
    claimed_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    heartbeat_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )
    timeout_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), nullable=True
    )

    # Failure detail (set when status='failed'); error_code is machine-readable so
    # the Recovery agent (plan 10) can branch on it.
    error_code: Mapped[str | None] = mapped_column(String, nullable=True)
    error_message: Mapped[str | None] = mapped_column(String, nullable=True)

    # The verified report, null until the run completes. ``model_reports`` also
    # references ``model_runs``, so this side of the mutual FK is created via ALTER
    # (use_alter) — matching the migration and breaking the metadata sort cycle so
    # create_all / the test TRUNCATE ordering stay unambiguous.
    model_report_id: Mapped[str | None] = mapped_column(
        ForeignKey(
            "model_reports.id",
            use_alter=True,
            name="fk_model_runs_model_report_id_model_reports",
        ),
        nullable=True,
    )

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class CandidateResult(Base):
    __tablename__ = "candidate_results"

    id: Mapped[str] = mapped_column(String, primary_key=True)  # candidate_…
    model_run_id: Mapped[str] = mapped_column(
        ForeignKey("model_runs.id"), index=True
    )
    # Semantic id from the plan (baseline/interpretable_tree/linear_model/ensemble)
    # and its resolved WEKA class + persisted model name (audit of what actually ran).
    model_id: Mapped[str] = mapped_column(String)
    model_label: Mapped[str] = mapped_column(String)
    weka_class: Mapped[str] = mapped_column(String)
    weka_model_name: Mapped[str | None] = mapped_column(String, nullable=True)

    primary_metric_value: Mapped[float | None] = mapped_column(Float, nullable=True)
    secondary_metrics: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    raw_evaluation: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    # Review-checklist additions (all nullable JSONB, same pattern as raw_evaluation).
    # cv_variation: per-fold CV spread (item 2). residual_points: sampled
    # actual/predicted/residual cloud for the regression error plot (item 3).
    cv_variation: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    residual_points: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    # Regression-only, per-candidate (Model Card feature): populated for every
    # evaluated non-baseline candidate, not just the selected one.
    residual_summary: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    # Cached ModelCard payload (Model Card feature) — built once on first request and
    # reused thereafter, since the underlying facts are immutable after completion.
    model_card: Mapped[dict | None] = mapped_column(JSONB, nullable=True)

    rank: Mapped[int | None] = mapped_column(Integer, nullable=True)
    is_selected: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_baseline: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # A candidate that failed to train/evaluate is recorded, never dropped (§5.5).
    failed: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    error: Mapped[str | None] = mapped_column(String, nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class ModelReport(Base):
    __tablename__ = "model_reports"

    id: Mapped[str] = mapped_column(String, primary_key=True)  # modelreport_…
    model_run_id: Mapped[str] = mapped_column(
        ForeignKey("model_runs.id"), index=True
    )
    # Mirrors the glamli_contracts.ModelReport shape (master §5.6). The scalar fields
    # are columns; the variable/nested fields are JSONB.
    selected_model_id: Mapped[str] = mapped_column(String)
    selected_model_label: Mapped[str] = mapped_column(String)
    primary_metric_name: Mapped[str] = mapped_column(String)
    primary_metric_value: Mapped[float] = mapped_column(Float)
    baseline_metric_value: Mapped[float] = mapped_column(Float)
    confusion_matrix: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    class_distribution: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    residual_summary: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    # Run-level review diagnostics (item 5 — feature ranking + overfitting learning
    # curve; item 6 — captured winner threshold/PR/calibration curves). Nullable JSONB.
    feature_ranking: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    learning_curve: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    # "What the model paid attention to" evidence (§05 redesign). A FeatureAttention
    # object stored verbatim as JSONB. Nullable — None on old rows / failed derivation.
    feature_attention: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    diagnostics: Mapped[dict | None] = mapped_column(JSONB, nullable=True)
    limitations: Mapped[list | None] = mapped_column(JSONB, nullable=True)
    warnings: Mapped[list | None] = mapped_column(JSONB, nullable=True)

    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
