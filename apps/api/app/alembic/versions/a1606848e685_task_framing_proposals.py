"""task_framing_proposals

Caches the Task Framing agent's ORIGINAL recommendation per dataset (business
goal, task type, target, leakage columns/reasons, assumptions, clarification) so
the Domain stage can read it back instead of re-running the LLM on every visit
(see app/models/task_framing_proposal.py). One row per dataset_id (upserted in
place), NOT versioned like domain_specifications — mirrors dataset_familiarity's
shape exactly.

Revision ID: a1606848e685
Revises: 128455eacd38
Create Date: 2026-07-11 11:53:50.291927
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'a1606848e685'
down_revision: str | None = '128455eacd38'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        'task_framing_proposals',
        sa.Column('id', sa.String(), nullable=False),
        sa.Column('dataset_id', sa.String(), nullable=False),
        sa.Column('study_session_id', sa.String(), nullable=False),
        sa.Column('business_goal', sa.String(), nullable=False),
        sa.Column('task_type', sa.String(), nullable=False),
        sa.Column('target_column', sa.String(), nullable=True),
        sa.Column('prediction_unit', sa.String(), nullable=False),
        sa.Column('positive_class', sa.String(), nullable=True),
        sa.Column('success_priority', sa.String(), nullable=False),
        sa.Column('excluded_columns', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column('possible_leakage_columns', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column('possible_leakage_reasons', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column('assumptions', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column('clarification_required', sa.Boolean(), nullable=False),
        sa.Column('clarification_question', sa.String(), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.ForeignKeyConstraint(['dataset_id'], ['datasets.id'], name=op.f('fk_task_framing_proposals_dataset_id_datasets')),
        sa.ForeignKeyConstraint(['study_session_id'], ['study_sessions.id'], name=op.f('fk_task_framing_proposals_study_session_id_study_sessions')),
        sa.PrimaryKeyConstraint('id', name=op.f('pk_task_framing_proposals')),
        sa.UniqueConstraint('dataset_id', name='uq_task_framing_proposals_dataset_id'),
    )
    op.create_index(op.f('ix_task_framing_proposals_dataset_id'), 'task_framing_proposals', ['dataset_id'], unique=False)
    op.create_index(op.f('ix_task_framing_proposals_study_session_id'), 'task_framing_proposals', ['study_session_id'], unique=False)


def downgrade() -> None:
    op.drop_index(op.f('ix_task_framing_proposals_study_session_id'), table_name='task_framing_proposals')
    op.drop_index(op.f('ix_task_framing_proposals_dataset_id'), table_name='task_framing_proposals')
    op.drop_table('task_framing_proposals')
