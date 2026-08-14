"""drop data_findings table (Dataset Orientation replaces the Data Analyst)

Revision ID: a1f2c3d4e5b6
Revises: f845c3c5f930
Create Date: 2026-06-28 00:00:00.000000

The technical Data-Analyst findings surface (per-finding cards backed by the
``data_findings`` table) was replaced by the Dataset Orientation agent, which writes
a single novice-facing welcome to ``chat_messages`` (``kind="orientation"``) instead.
The ``data_findings`` table is no longer written or read, so it is dropped here.
``downgrade`` recreates it exactly as ``f845c3c5f930`` did.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'a1f2c3d4e5b6'
down_revision: str | None = 'f845c3c5f930'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_index(op.f('ix_data_findings_task_attempt_id'), table_name='data_findings')
    op.drop_index(op.f('ix_data_findings_study_session_id'), table_name='data_findings')
    op.drop_index(op.f('ix_data_findings_dataset_id'), table_name='data_findings')
    op.drop_table('data_findings')


def downgrade() -> None:
    op.create_table(
        'data_findings',
        sa.Column('id', sa.String(), nullable=False),
        sa.Column('study_session_id', sa.String(), nullable=False),
        sa.Column('task_attempt_id', sa.String(), nullable=True),
        sa.Column('dataset_id', sa.String(), nullable=True),
        sa.Column('agent_run_id', sa.String(), nullable=True),
        sa.Column('title', sa.String(), nullable=False),
        sa.Column('observation', sa.Text(), nullable=False),
        sa.Column('evidence', sa.Text(), nullable=False),
        sa.Column('implication', sa.Text(), nullable=True),
        sa.Column('importance', sa.String(), nullable=False),
        sa.Column('finding_type', sa.String(), nullable=False),
        sa.Column('requires_user_decision', sa.Boolean(), nullable=False),
        sa.Column('prompt_version', sa.String(), nullable=True),
        sa.Column('ordinal', sa.Integer(), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.ForeignKeyConstraint(['study_session_id'], ['study_sessions.id'], name=op.f('fk_data_findings_study_session_id_study_sessions')),
        sa.PrimaryKeyConstraint('id', name=op.f('pk_data_findings')),
    )
    op.create_index(op.f('ix_data_findings_dataset_id'), 'data_findings', ['dataset_id'], unique=False)
    op.create_index(op.f('ix_data_findings_study_session_id'), 'data_findings', ['study_session_id'], unique=False)
    op.create_index(op.f('ix_data_findings_task_attempt_id'), 'data_findings', ['task_attempt_id'], unique=False)
