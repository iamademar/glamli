"""dataset_user_metadata

Adds ``datasets.user_metadata`` (nullable String): optional free-text notes or a
data dictionary the user attaches alongside the CSV/ARFF at upload. It is never
sent to WEKA — it is injected as fenced, untrusted context into the shared agent
prompt (see ``app/services/weka_facts.py::facts_prompt``) so every dataset-grounded
LLM call can read it. Optional, so the column is nullable and existing rows stay
valid.

Revision ID: f2a9c1e30b48
Revises: c4f81d9a6e57
Create Date: 2026-07-17 00:00:00.000000
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'f2a9c1e30b48'
down_revision: str | None = 'c4f81d9a6e57'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        'datasets',
        sa.Column('user_metadata', sa.String(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column('datasets', 'user_metadata')
