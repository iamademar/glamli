"""explore_column_narrative_drafts

Caches the Explore column-narratives agent's last drafted structured narratives
for a dataset (see app/models/explore_column_narrative_draft.py) so the Explore
column modal can render the grounded and theorized parts on reload without
re-running the LLM. One row per dataset_id (upserted in place), NOT versioned —
mirrors column_description_drafts' shape, but the JSONB holds a structured
{column: {grounded, grounded_source, theorized}} map rather than a flat
{column: note} one (the flat map stays in column_description_drafts, which the
Domain stage also reads).

Revision ID: b1d7e9f4a2c3
Revises: f2a9c1e30b48
Create Date: 2026-07-21 00:00:00.000000
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'b1d7e9f4a2c3'
down_revision: str | None = 'f2a9c1e30b48'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        'explore_column_narrative_drafts',
        sa.Column('id', sa.String(), nullable=False),
        sa.Column('dataset_id', sa.String(), nullable=False),
        sa.Column('study_session_id', sa.String(), nullable=False),
        sa.Column('narratives', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.ForeignKeyConstraint(['dataset_id'], ['datasets.id'], name=op.f('fk_explore_column_narrative_drafts_dataset_id_datasets')),
        sa.ForeignKeyConstraint(['study_session_id'], ['study_sessions.id'], name=op.f('fk_explore_column_narrative_drafts_study_session_id_study_sessions')),
        sa.PrimaryKeyConstraint('id', name=op.f('pk_explore_column_narrative_drafts')),
        sa.UniqueConstraint('dataset_id', name='uq_explore_column_narrative_drafts_dataset_id'),
    )
    op.create_index(op.f('ix_explore_column_narrative_drafts_dataset_id'), 'explore_column_narrative_drafts', ['dataset_id'], unique=False)
    op.create_index(op.f('ix_explore_column_narrative_drafts_study_session_id'), 'explore_column_narrative_drafts', ['study_session_id'], unique=False)


def downgrade() -> None:
    op.drop_index(op.f('ix_explore_column_narrative_drafts_study_session_id'), table_name='explore_column_narrative_drafts')
    op.drop_index(op.f('ix_explore_column_narrative_drafts_dataset_id'), table_name='explore_column_narrative_drafts')
    op.drop_table('explore_column_narrative_drafts')
