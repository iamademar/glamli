"""experiment_plan_recommended_metric

Adds the Setup step-4 (Metric) editor's frozen-snapshot column to
``experiment_plans``: ``recommended_primary_metric`` (String) — the frozen snapshot of
the Experiment Planner's ORIGINAL (version-1) primary metric, mirroring
``recommended_evaluation_method`` / ``recommended_model_ids``, so the Setup metric
editor can show a "Recommended" pill that stays pinned to the original proposal rather
than drifting when the user edits the metric.

No backfill: this column did not exist when any current row was written. Left NULL, the
service layer falls back to the row's own ``primary_metric`` for a legacy row (the same
``is not None`` sentinel convention the other ``recommended_*`` columns use).

Revision ID: b7d21e8a4c93
Revises: a3e7c9d15f20
Create Date: 2026-07-27 00:00:00.000000
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'b7d21e8a4c93'
down_revision: str | None = 'a3e7c9d15f20'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        'experiment_plans',
        sa.Column('recommended_primary_metric', sa.String(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column('experiment_plans', 'recommended_primary_metric')
