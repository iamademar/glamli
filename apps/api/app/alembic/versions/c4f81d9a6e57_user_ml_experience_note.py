"""user_ml_experience_note

Adds ``users.ml_experience_note`` (nullable String): an optional free-text
"what's your experience with data or ML" answer captured at anonymous session
start (study_mode). It refines agent explanation tone within the existing
``ml_expertise`` self-report — see ``app/agents/tone.py`` — but is not required,
so the column is nullable and existing rows stay valid.

Revision ID: c4f81d9a6e57
Revises: e7b2f9a04c31
Create Date: 2026-07-16 00:00:00.000000
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'c4f81d9a6e57'
down_revision: str | None = 'e7b2f9a04c31'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        'users',
        sa.Column('ml_experience_note', sa.String(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column('users', 'ml_experience_note')
