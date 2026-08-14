"""user_ml_expertise

Adds ``ml_expertise`` (String, default ``'beginner'``) to ``users``: a
self-reported sign-up answer (beginner | intermediate | advanced). This is a
deliberately simplified, static re-entry of part of the withdrawn master §5.8
"Expertise Calibration" concept — a fixed self-report, not the removed
LLM-driven classifier (``expertise_assessments`` etc. stay removed). Existing
rows backfill to ``'beginner'`` via the server default so no NULL migration
step is needed.

Revision ID: b13cdf8a2778
Revises: c6a91f4d8b2e
Create Date: 2026-07-09 00:00:00.000000
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'b13cdf8a2778'
down_revision: str | None = 'c6a91f4d8b2e'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        'users',
        sa.Column('ml_expertise', sa.String(), nullable=False, server_default='beginner'),
    )


def downgrade() -> None:
    op.drop_column('users', 'ml_expertise')
