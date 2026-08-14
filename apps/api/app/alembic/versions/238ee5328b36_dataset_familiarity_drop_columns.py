"""dataset_familiarity_drop_columns

The dataset familiarity self-report was simplified from overall + per-column
to overall only (asked once in a required modal on Upload rather than a long
per-column review). Drops the now-unused `columns` JSONB column.

Revision ID: 238ee5328b36
Revises: 4193b5574366
Create Date: 2026-07-09 00:00:00.000000
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = '238ee5328b36'
down_revision: str | None = '4193b5574366'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_column('dataset_familiarity', 'columns')


def downgrade() -> None:
    op.add_column(
        'dataset_familiarity',
        sa.Column('columns', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )
