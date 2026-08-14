"""experiment_plan_evaluation_params

Adds the Setup step-5 (Evaluation) editable-parameter columns to
``experiment_plans``: ``cv_folds`` (Integer), ``split_seed`` (Integer),
``split_train_percent`` (Float), ``split_preserve_order`` (Boolean), and
``recommended_evaluation_method`` (String) — the frozen snapshot of the planner's
ORIGINAL (version-1) evaluation method, mirroring ``recommended_model_ids``, so the
Setup evaluation editor can show a "Recommended" pill.

No backfill: these columns did not exist when any current row was written. Left
NULL, the service layer falls back to the executor's historical defaults (10
folds, seed 42, 66% train, shuffled) for a legacy row.

Revision ID: c6a91f4d8b2e
Revises: 97a2359d71ad
Create Date: 2026-07-08 00:00:00.000000
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'c6a91f4d8b2e'
down_revision: str | None = '97a2359d71ad'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column('experiment_plans', sa.Column('cv_folds', sa.Integer(), nullable=True))
    op.add_column('experiment_plans', sa.Column('split_seed', sa.Integer(), nullable=True))
    op.add_column(
        'experiment_plans', sa.Column('split_train_percent', sa.Float(), nullable=True)
    )
    op.add_column(
        'experiment_plans', sa.Column('split_preserve_order', sa.Boolean(), nullable=True)
    )
    op.add_column(
        'experiment_plans',
        sa.Column('recommended_evaluation_method', sa.String(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column('experiment_plans', 'recommended_evaluation_method')
    op.drop_column('experiment_plans', 'split_preserve_order')
    op.drop_column('experiment_plans', 'split_train_percent')
    op.drop_column('experiment_plans', 'split_seed')
    op.drop_column('experiment_plans', 'cv_folds')
