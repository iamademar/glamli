"""dataset_familiarity_note

Adds ``dataset_familiarity.familiarity_note`` (nullable String): an optional
free-text "anything you'd like to add about this dataset" answer captured in the
required familiarity modal on Upload. It refines agent explanation tone within
the existing ``overall_familiarity`` self-report — see
``app/services/dataset_familiarity_service.py`` — but is not required, so the
column is nullable and existing rows stay valid.

Mirrors ``c4f81d9a6e57_user_ml_experience_note``, which does the same thing for
the participant's general ML background at session start.

Revision ID: f5c39a71b0e4
Revises: b7d21e8a4c93
Create Date: 2026-07-27 00:00:00.000000
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'f5c39a71b0e4'
down_revision: str | None = 'b7d21e8a4c93'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        'dataset_familiarity',
        sa.Column('familiarity_note', sa.String(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column('dataset_familiarity', 'familiarity_note')
