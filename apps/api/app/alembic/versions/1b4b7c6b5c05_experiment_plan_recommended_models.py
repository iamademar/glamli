"""experiment_plan_recommended_models

Adds ``recommended_model_ids`` (JSONB list) to ``experiment_plans``: a frozen snapshot of
the Experiment Planner's ORIGINAL (version-1) candidate model ids for each dataset lineage.
The Setup step-4 "Recommended" pill pins to this, so it no longer drifts when the user edits
the candidate model list (each edit writes a new immutable version). Mirrors the
``recommended_preprocessing_*`` columns. Backfills every existing row from its dataset's
version-1 plan.

Revision ID: 1b4b7c6b5c05
Revises: 86a5be4c2058
Create Date: 2026-07-07 22:10:00.000000
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = '1b4b7c6b5c05'
down_revision: str | None = '86a5be4c2058'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Backfill every version of each dataset lineage with that lineage's VERSION-1 value.
# DISTINCT ON (dataset_id) + ORDER BY dataset_id, version ASC selects the min-version
# (v1) row per dataset; the correlated UPDATE fans that value across all its versions.
_BACKFILL = """
UPDATE experiment_plans ep
SET recommended_model_ids = v1.candidate_model_ids
FROM (
    SELECT DISTINCT ON (dataset_id)
        dataset_id, candidate_model_ids
    FROM experiment_plans
    ORDER BY dataset_id, version ASC
) v1
WHERE ep.dataset_id = v1.dataset_id
"""


def upgrade() -> None:
    op.add_column(
        'experiment_plans',
        sa.Column(
            'recommended_model_ids',
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=True,
        ),
    )
    op.execute(sa.text(_BACKFILL))


def downgrade() -> None:
    op.drop_column('experiment_plans', 'recommended_model_ids')
