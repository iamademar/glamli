"""experiment_plan_recommended_preprocessing

Adds ``recommended_preprocessing_steps`` (JSONB list) and
``recommended_preprocessing_rationale`` (JSONB dict) to ``experiment_plans``: a frozen
snapshot of the Experiment Planner's ORIGINAL (version-1) recommendation for each dataset
lineage. The Setup "Recommended" pill and per-step "why" text pin to these, so they no
longer drift when the user edits the plan (each edit writes a new immutable version).
Backfills every existing row from its dataset's version-1 plan.

Revision ID: 86a5be4c2058
Revises: 9448323fc101
Create Date: 2026-07-07 21:09:46.618536
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = '86a5be4c2058'
down_revision: str | None = '9448323fc101'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Backfill every version of each dataset lineage with that lineage's VERSION-1 values.
# DISTINCT ON (dataset_id) + ORDER BY dataset_id, version ASC selects the min-version
# (v1) row per dataset; the correlated UPDATE fans those values across all its versions.
_BACKFILL = """
UPDATE experiment_plans ep
SET recommended_preprocessing_steps = v1.preprocessing_steps,
    recommended_preprocessing_rationale = v1.preprocessing_rationale
FROM (
    SELECT DISTINCT ON (dataset_id)
        dataset_id, preprocessing_steps, preprocessing_rationale
    FROM experiment_plans
    ORDER BY dataset_id, version ASC
) v1
WHERE ep.dataset_id = v1.dataset_id
"""


def upgrade() -> None:
    op.add_column(
        'experiment_plans',
        sa.Column(
            'recommended_preprocessing_steps',
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=True,
        ),
    )
    op.add_column(
        'experiment_plans',
        sa.Column(
            'recommended_preprocessing_rationale',
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=True,
        ),
    )
    op.execute(sa.text(_BACKFILL))


def downgrade() -> None:
    op.drop_column('experiment_plans', 'recommended_preprocessing_rationale')
    op.drop_column('experiment_plans', 'recommended_preprocessing_steps')
