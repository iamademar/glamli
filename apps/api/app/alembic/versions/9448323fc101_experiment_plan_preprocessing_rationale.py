"""experiment_plan_preprocessing_rationale

Adds ``preprocessing_rationale`` (JSONB) to ``experiment_plans``: a map from each
chosen preprocessing step id → a one-sentence, dataset-specific reason the step is
recommended, produced by the Experiment Planner. Nullable and defaults to an empty
map, so existing plans keep working (the UI falls back to a static per-step sentence).

Revision ID: 9448323fc101
Revises: b3f5a7c91d64
Create Date: 2026-07-07 15:57:02.739805
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = '9448323fc101'
down_revision: str | None = 'b3f5a7c91d64'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        'experiment_plans',
        sa.Column(
            'preprocessing_rationale',
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=True,
        ),
    )


def downgrade() -> None:
    op.drop_column('experiment_plans', 'preprocessing_rationale')
