"""drop study_sessions task_sequence

Revision ID: af803d036155
Revises: 2b506485ae22
Create Date: 2026-06-26 14:58:29.725233
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'af803d036155'
down_revision: str | None = '2b506485ae22'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.drop_column('study_sessions', 'task_sequence')


def downgrade() -> None:
    # Re-add NOT NULL with a server_default so existing rows get a value; the
    # original column had no server default (Python default=list), but a plain
    # NOT NULL add would fail on a populated table.
    op.add_column(
        'study_sessions',
        sa.Column(
            'task_sequence',
            postgresql.JSONB(astext_type=sa.Text()),
            autoincrement=False,
            nullable=False,
            server_default=sa.text("'[]'::jsonb"),
        ),
    )
