"""model_runs, candidate_results, model_reports

Deterministic experiment execution for the Run stage (master §12, §14, plan 09).
``model_runs`` is created queued by POST /api/model-runs and claimed by the worker
with FOR UPDATE SKIP LOCKED. ``candidate_results`` records every trained candidate
(including failures). ``model_reports`` holds the single verified ModelReport.

model_runs and model_reports reference each other (model_runs.model_report_id →
model_reports.id, model_reports.model_run_id → model_runs.id), so the mutual FK is
added after both tables exist.

Revision ID: d3f6a8b21c05
Revises: c2e5f7a91b34
Create Date: 2026-07-01 00:00:00.000000
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'd3f6a8b21c05'
down_revision: str | None = 'c2e5f7a91b34'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        'model_runs',
        sa.Column('id', sa.String(), nullable=False),
        sa.Column('experiment_plan_id', sa.String(), nullable=False),
        sa.Column('dataset_id', sa.String(), nullable=False),
        sa.Column('study_session_id', sa.String(), nullable=False),
        sa.Column('condition_run_id', sa.String(), nullable=True),
        sa.Column('task_attempt_id', sa.String(), nullable=True),
        sa.Column('status', sa.String(), nullable=False, server_default=sa.text("'queued'")),
        sa.Column('stage', sa.String(), nullable=True),
        sa.Column('idempotency_key', sa.String(), nullable=True),
        sa.Column('claimed_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('heartbeat_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('timeout_at', sa.DateTime(timezone=True), nullable=True),
        sa.Column('error_code', sa.String(), nullable=True),
        sa.Column('error_message', sa.String(), nullable=True),
        # FK to model_reports added after that table exists (mutual reference).
        sa.Column('model_report_id', sa.String(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.ForeignKeyConstraint(['experiment_plan_id'], ['experiment_plans.id'], name=op.f('fk_model_runs_experiment_plan_id_experiment_plans')),
        sa.ForeignKeyConstraint(['dataset_id'], ['datasets.id'], name=op.f('fk_model_runs_dataset_id_datasets')),
        sa.ForeignKeyConstraint(['study_session_id'], ['study_sessions.id'], name=op.f('fk_model_runs_study_session_id_study_sessions')),
        sa.ForeignKeyConstraint(['condition_run_id'], ['condition_runs.id'], name=op.f('fk_model_runs_condition_run_id_condition_runs')),
        sa.ForeignKeyConstraint(['task_attempt_id'], ['task_attempts.id'], name=op.f('fk_model_runs_task_attempt_id_task_attempts')),
        sa.PrimaryKeyConstraint('id', name=op.f('pk_model_runs')),
        sa.UniqueConstraint('study_session_id', 'idempotency_key', name='uq_model_runs_study_session_id_idempotency_key'),
    )
    op.create_index(op.f('ix_model_runs_experiment_plan_id'), 'model_runs', ['experiment_plan_id'], unique=False)
    op.create_index(op.f('ix_model_runs_dataset_id'), 'model_runs', ['dataset_id'], unique=False)
    op.create_index(op.f('ix_model_runs_study_session_id'), 'model_runs', ['study_session_id'], unique=False)
    op.create_index(op.f('ix_model_runs_condition_run_id'), 'model_runs', ['condition_run_id'], unique=False)
    op.create_index(op.f('ix_model_runs_task_attempt_id'), 'model_runs', ['task_attempt_id'], unique=False)
    op.create_index(op.f('ix_model_runs_status'), 'model_runs', ['status'], unique=False)

    op.create_table(
        'model_reports',
        sa.Column('id', sa.String(), nullable=False),
        sa.Column('model_run_id', sa.String(), nullable=False),
        sa.Column('selected_model_id', sa.String(), nullable=False),
        sa.Column('selected_model_label', sa.String(), nullable=False),
        sa.Column('primary_metric_name', sa.String(), nullable=False),
        sa.Column('primary_metric_value', sa.Float(), nullable=False),
        sa.Column('baseline_metric_value', sa.Float(), nullable=False),
        sa.Column('confusion_matrix', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column('class_distribution', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column('residual_summary', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column('limitations', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column('warnings', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.ForeignKeyConstraint(['model_run_id'], ['model_runs.id'], name=op.f('fk_model_reports_model_run_id_model_runs')),
        sa.PrimaryKeyConstraint('id', name=op.f('pk_model_reports')),
    )
    op.create_index(op.f('ix_model_reports_model_run_id'), 'model_reports', ['model_run_id'], unique=False)

    op.create_table(
        'candidate_results',
        sa.Column('id', sa.String(), nullable=False),
        sa.Column('model_run_id', sa.String(), nullable=False),
        sa.Column('model_id', sa.String(), nullable=False),
        sa.Column('model_label', sa.String(), nullable=False),
        sa.Column('weka_class', sa.String(), nullable=False),
        sa.Column('weka_model_name', sa.String(), nullable=True),
        sa.Column('primary_metric_value', sa.Float(), nullable=True),
        sa.Column('secondary_metrics', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column('raw_evaluation', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column('rank', sa.Integer(), nullable=True),
        sa.Column('is_selected', sa.Boolean(), nullable=False, server_default=sa.text('false')),
        sa.Column('is_baseline', sa.Boolean(), nullable=False, server_default=sa.text('false')),
        sa.Column('failed', sa.Boolean(), nullable=False, server_default=sa.text('false')),
        sa.Column('error', sa.String(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.ForeignKeyConstraint(['model_run_id'], ['model_runs.id'], name=op.f('fk_candidate_results_model_run_id_model_runs')),
        sa.PrimaryKeyConstraint('id', name=op.f('pk_candidate_results')),
    )
    op.create_index(op.f('ix_candidate_results_model_run_id'), 'candidate_results', ['model_run_id'], unique=False)

    # Now that model_reports exists, add the mutual FK from model_runs.
    op.create_foreign_key(
        op.f('fk_model_runs_model_report_id_model_reports'),
        'model_runs',
        'model_reports',
        ['model_report_id'],
        ['id'],
    )


def downgrade() -> None:
    op.drop_constraint(op.f('fk_model_runs_model_report_id_model_reports'), 'model_runs', type_='foreignkey')
    op.drop_index(op.f('ix_candidate_results_model_run_id'), table_name='candidate_results')
    op.drop_table('candidate_results')
    op.drop_index(op.f('ix_model_reports_model_run_id'), table_name='model_reports')
    op.drop_table('model_reports')
    op.drop_index(op.f('ix_model_runs_status'), table_name='model_runs')
    op.drop_index(op.f('ix_model_runs_task_attempt_id'), table_name='model_runs')
    op.drop_index(op.f('ix_model_runs_condition_run_id'), table_name='model_runs')
    op.drop_index(op.f('ix_model_runs_study_session_id'), table_name='model_runs')
    op.drop_index(op.f('ix_model_runs_dataset_id'), table_name='model_runs')
    op.drop_index(op.f('ix_model_runs_experiment_plan_id'), table_name='model_runs')
    op.drop_table('model_runs')
