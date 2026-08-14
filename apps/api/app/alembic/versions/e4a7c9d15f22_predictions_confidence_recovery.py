"""predictions, confidence_probes, recovery_attempts

Predict-stage + recovery tables (master §5.6, §5.7, §8 Stage 5, §12, plan 10).
``predictions`` records a single participant case scored against the real selected
model of a completed run (with the model's own distribution as the confidence).
``confidence_probes`` captures the trust-calibration + action responses; recording
one unlocks the Predict→Complete gate. ``recovery_attempts`` audits the Recovery
agent's decisions; the worker enforces the ≤1-per-op / ≤2-per-run limits against
these rows.

Revision ID: e4a7c9d15f22
Revises: d3f6a8b21c05
Create Date: 2026-07-02 00:00:00.000000
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'e4a7c9d15f22'
down_revision: str | None = 'd3f6a8b21c05'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        'predictions',
        sa.Column('id', sa.String(), nullable=False),
        sa.Column('study_session_id', sa.String(), nullable=False),
        sa.Column('model_run_id', sa.String(), nullable=False),
        sa.Column('dataset_id', sa.String(), nullable=False),
        sa.Column('inputs', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column('predicted_class', sa.String(), nullable=True),
        sa.Column('predicted_value', sa.Float(), nullable=True),
        sa.Column('distribution', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column('confidence', sa.Float(), nullable=True),
        sa.Column('explanation', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.ForeignKeyConstraint(['study_session_id'], ['study_sessions.id'], name=op.f('fk_predictions_study_session_id_study_sessions')),
        sa.ForeignKeyConstraint(['model_run_id'], ['model_runs.id'], name=op.f('fk_predictions_model_run_id_model_runs')),
        sa.ForeignKeyConstraint(['dataset_id'], ['datasets.id'], name=op.f('fk_predictions_dataset_id_datasets')),
        sa.PrimaryKeyConstraint('id', name=op.f('pk_predictions')),
    )
    op.create_index(op.f('ix_predictions_study_session_id'), 'predictions', ['study_session_id'], unique=False)
    op.create_index(op.f('ix_predictions_model_run_id'), 'predictions', ['model_run_id'], unique=False)
    op.create_index(op.f('ix_predictions_dataset_id'), 'predictions', ['dataset_id'], unique=False)

    op.create_table(
        'confidence_probes',
        sa.Column('id', sa.String(), nullable=False),
        sa.Column('study_session_id', sa.String(), nullable=False),
        sa.Column('prediction_id', sa.String(), nullable=True),
        sa.Column('confidence_rating', sa.String(), nullable=False),
        sa.Column('action_choice', sa.String(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.ForeignKeyConstraint(['study_session_id'], ['study_sessions.id'], name=op.f('fk_confidence_probes_study_session_id_study_sessions')),
        sa.ForeignKeyConstraint(['prediction_id'], ['predictions.id'], name=op.f('fk_confidence_probes_prediction_id_predictions')),
        sa.PrimaryKeyConstraint('id', name=op.f('pk_confidence_probes')),
    )
    op.create_index(op.f('ix_confidence_probes_study_session_id'), 'confidence_probes', ['study_session_id'], unique=False)
    op.create_index(op.f('ix_confidence_probes_prediction_id'), 'confidence_probes', ['prediction_id'], unique=False)

    op.create_table(
        'recovery_attempts',
        sa.Column('id', sa.String(), nullable=False),
        sa.Column('model_run_id', sa.String(), nullable=False),
        sa.Column('operation', sa.String(), nullable=False),
        sa.Column('error_code', sa.String(), nullable=False),
        sa.Column('attempt_number', sa.Integer(), nullable=False),
        sa.Column('recovery_action', sa.String(), nullable=False),
        sa.Column('requires_confirmation', sa.Boolean(), nullable=False, server_default=sa.text('false')),
        sa.Column('user_message', sa.String(), nullable=False),
        sa.Column('succeeded', sa.Boolean(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.ForeignKeyConstraint(['model_run_id'], ['model_runs.id'], name=op.f('fk_recovery_attempts_model_run_id_model_runs')),
        sa.PrimaryKeyConstraint('id', name=op.f('pk_recovery_attempts')),
    )
    op.create_index(op.f('ix_recovery_attempts_model_run_id'), 'recovery_attempts', ['model_run_id'], unique=False)


def downgrade() -> None:
    op.drop_index(op.f('ix_recovery_attempts_model_run_id'), table_name='recovery_attempts')
    op.drop_table('recovery_attempts')
    op.drop_index(op.f('ix_confidence_probes_prediction_id'), table_name='confidence_probes')
    op.drop_index(op.f('ix_confidence_probes_study_session_id'), table_name='confidence_probes')
    op.drop_table('confidence_probes')
    op.drop_index(op.f('ix_predictions_dataset_id'), table_name='predictions')
    op.drop_index(op.f('ix_predictions_model_run_id'), table_name='predictions')
    op.drop_index(op.f('ix_predictions_study_session_id'), table_name='predictions')
    op.drop_table('predictions')
