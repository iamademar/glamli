"""column_description_drafts

Caches the column-descriptions agent's last drafted per-column notes for a
dataset (see app/models/column_description_draft.py) so the Domain stage can read
them back instead of re-running the LLM on every visit. One row per dataset_id
(upserted in place), NOT versioned like domain_specifications — mirrors
dataset_familiarity's / task_framing_proposals' shape exactly.

Revision ID: a8cc7e842eb2
Revises: a1606848e685
Create Date: 2026-07-11 13:08:46.438885
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'a8cc7e842eb2'
down_revision: str | None = 'a1606848e685'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        'column_description_drafts',
        sa.Column('id', sa.String(), nullable=False),
        sa.Column('dataset_id', sa.String(), nullable=False),
        sa.Column('study_session_id', sa.String(), nullable=False),
        sa.Column('descriptions', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.ForeignKeyConstraint(['dataset_id'], ['datasets.id'], name=op.f('fk_column_description_drafts_dataset_id_datasets')),
        sa.ForeignKeyConstraint(['study_session_id'], ['study_sessions.id'], name=op.f('fk_column_description_drafts_study_session_id_study_sessions')),
        sa.PrimaryKeyConstraint('id', name=op.f('pk_column_description_drafts')),
        sa.UniqueConstraint('dataset_id', name='uq_column_description_drafts_dataset_id'),
    )
    op.create_index(op.f('ix_column_description_drafts_dataset_id'), 'column_description_drafts', ['dataset_id'], unique=False)
    op.create_index(op.f('ix_column_description_drafts_study_session_id'), 'column_description_drafts', ['study_session_id'], unique=False)


def downgrade() -> None:
    op.drop_index(op.f('ix_column_description_drafts_study_session_id'), table_name='column_description_drafts')
    op.drop_index(op.f('ix_column_description_drafts_dataset_id'), table_name='column_description_drafts')
    op.drop_table('column_description_drafts')
