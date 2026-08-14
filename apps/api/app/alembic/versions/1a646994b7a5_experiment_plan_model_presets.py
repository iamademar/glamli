"""experiment_plan_model_presets

Adds ``preset_model_ids`` and ``preset_descriptions`` (both JSONB) to
``experiment_plans``: a frozen snapshot of the Experiment Planner's ORIGINAL
(version-1) three named model presets — {presetName: [modelIds...]} /
{presetName: description} — offered alongside ``recommended_model_ids`` so the
Setup model editor can show a preset picker (recommended starter /
explainability-first / accuracy-oriented). Mirrors ``recommended_model_ids``.

No backfill: these columns did not exist when any current row was written, so
every existing plan predates the preset picker entirely. Left NULL, the Setup
model editor degrades gracefully to a custom-only view for those plans rather
than needing a synthesized backfill.

Revision ID: 1a646994b7a5
Revises: 1b4b7c6b5c05
Create Date: 2026-07-08 12:55:46.930448
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = '1a646994b7a5'
down_revision: str | None = '1b4b7c6b5c05'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        'experiment_plans',
        sa.Column(
            'preset_model_ids',
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=True,
        ),
    )
    op.add_column(
        'experiment_plans',
        sa.Column(
            'preset_descriptions',
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=True,
        ),
    )


def downgrade() -> None:
    op.drop_column('experiment_plans', 'preset_descriptions')
    op.drop_column('experiment_plans', 'preset_model_ids')
