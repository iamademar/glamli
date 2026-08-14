"""dataset_familiarity

The user's self-reported column-by-column familiarity for a dataset (a
deliberately simplified, static re-entry of part of the withdrawn master §5.8
"domain_familiarity" concept — see app/models/dataset_familiarity.py). One row
per dataset_id (upserted in place), NOT versioned like domain_specifications.

Revision ID: 4193b5574366
Revises: b13cdf8a2778
Create Date: 2026-07-09 00:00:00.000000
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = '4193b5574366'
down_revision: str | None = 'b13cdf8a2778'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        'dataset_familiarity',
        sa.Column('id', sa.String(), nullable=False),
        sa.Column('dataset_id', sa.String(), nullable=False),
        sa.Column('study_session_id', sa.String(), nullable=False),
        sa.Column('overall_familiarity', sa.String(), nullable=False),
        sa.Column('columns', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.ForeignKeyConstraint(['dataset_id'], ['datasets.id'], name=op.f('fk_dataset_familiarity_dataset_id_datasets')),
        sa.ForeignKeyConstraint(['study_session_id'], ['study_sessions.id'], name=op.f('fk_dataset_familiarity_study_session_id_study_sessions')),
        sa.PrimaryKeyConstraint('id', name=op.f('pk_dataset_familiarity')),
        sa.UniqueConstraint('dataset_id', name='uq_dataset_familiarity_dataset_id'),
    )
    op.create_index(op.f('ix_dataset_familiarity_dataset_id'), 'dataset_familiarity', ['dataset_id'], unique=False)
    op.create_index(op.f('ix_dataset_familiarity_study_session_id'), 'dataset_familiarity', ['study_session_id'], unique=False)


def downgrade() -> None:
    op.drop_index(op.f('ix_dataset_familiarity_study_session_id'), table_name='dataset_familiarity')
    op.drop_index(op.f('ix_dataset_familiarity_dataset_id'), table_name='dataset_familiarity')
    op.drop_table('dataset_familiarity')
