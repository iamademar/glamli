"""experiment_plans

Versioned user-confirmed experiment design for the Setup stage (master §12, plan 08).
One immutable row per save; "latest" is max(version) for a dataset_id. The ``confirmed``
boolean is flipped in place by the confirm endpoint and read by the Run-stage gate.

Revision ID: c2e5f7a91b34
Revises: b7e1a2c3d4f5
Create Date: 2026-07-01 00:00:00.000000
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'c2e5f7a91b34'
down_revision: str | None = 'b7e1a2c3d4f5'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        'experiment_plans',
        sa.Column('id', sa.String(), nullable=False),
        sa.Column('dataset_id', sa.String(), nullable=False),
        sa.Column('study_session_id', sa.String(), nullable=False),
        sa.Column('version', sa.Integer(), nullable=False),
        sa.Column('task_type', sa.String(), nullable=True),
        sa.Column('target_column', sa.String(), nullable=True),
        sa.Column('evaluation_method', sa.String(), nullable=True),
        sa.Column('primary_metric', sa.String(), nullable=True),
        sa.Column('rationale', sa.String(), nullable=True),
        sa.Column('requires_user_confirmation', sa.Boolean(), nullable=True),
        sa.Column('confirmed', sa.Boolean(), nullable=False, server_default=sa.text('false')),
        sa.Column('excluded_columns', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column('preprocessing_steps', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column('candidate_model_ids', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column('secondary_metrics', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column('limitations', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.ForeignKeyConstraint(['dataset_id'], ['datasets.id'], name=op.f('fk_experiment_plans_dataset_id_datasets')),
        sa.ForeignKeyConstraint(['study_session_id'], ['study_sessions.id'], name=op.f('fk_experiment_plans_study_session_id_study_sessions')),
        sa.PrimaryKeyConstraint('id', name=op.f('pk_experiment_plans')),
    )
    op.create_index(op.f('ix_experiment_plans_dataset_id'), 'experiment_plans', ['dataset_id'], unique=False)
    op.create_index(op.f('ix_experiment_plans_study_session_id'), 'experiment_plans', ['study_session_id'], unique=False)


def downgrade() -> None:
    op.drop_index(op.f('ix_experiment_plans_study_session_id'), table_name='experiment_plans')
    op.drop_index(op.f('ix_experiment_plans_dataset_id'), table_name='experiment_plans')
    op.drop_table('experiment_plans')
