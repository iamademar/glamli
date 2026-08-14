"""domain_specifications

Versioned user-confirmed problem framing for the Domain stage (master §12, plan 07).
One immutable row per save; "latest" is max(version) for a dataset_id.

Revision ID: 0214efa17789
Revises: a1f2c3d4e5b6
Create Date: 2026-06-30 00:00:00.000000
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = '0214efa17789'
down_revision: str | None = 'a1f2c3d4e5b6'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        'domain_specifications',
        sa.Column('id', sa.String(), nullable=False),
        sa.Column('dataset_id', sa.String(), nullable=False),
        sa.Column('study_session_id', sa.String(), nullable=False),
        sa.Column('version', sa.Integer(), nullable=False),
        sa.Column('task_type', sa.String(), nullable=True),
        sa.Column('target_column', sa.String(), nullable=True),
        sa.Column('business_goal', sa.String(), nullable=True),
        sa.Column('success_priority', sa.String(), nullable=True),
        sa.Column('costly_false_positive', sa.Boolean(), nullable=True),
        sa.Column('costly_false_negative', sa.Boolean(), nullable=True),
        sa.Column('excluded_columns', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column('possible_leakage_columns', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column('assumptions', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column('columns', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
        sa.ForeignKeyConstraint(['dataset_id'], ['datasets.id'], name=op.f('fk_domain_specifications_dataset_id_datasets')),
        sa.ForeignKeyConstraint(['study_session_id'], ['study_sessions.id'], name=op.f('fk_domain_specifications_study_session_id_study_sessions')),
        sa.PrimaryKeyConstraint('id', name=op.f('pk_domain_specifications')),
    )
    op.create_index(op.f('ix_domain_specifications_dataset_id'), 'domain_specifications', ['dataset_id'], unique=False)
    op.create_index(op.f('ix_domain_specifications_study_session_id'), 'domain_specifications', ['study_session_id'], unique=False)


def downgrade() -> None:
    op.drop_index(op.f('ix_domain_specifications_study_session_id'), table_name='domain_specifications')
    op.drop_index(op.f('ix_domain_specifications_dataset_id'), table_name='domain_specifications')
    op.drop_table('domain_specifications')
