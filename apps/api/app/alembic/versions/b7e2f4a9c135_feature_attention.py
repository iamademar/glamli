"""feature_attention

Adds ``model_reports.feature_attention`` — the run-level "what the model paid attention
to" evidence for the Run page §05 redesign. Per top-ranked column, its value ranges and
(classification) each class's rate within a range or (regression) the target's mean/IQR
within a range. A verbatim :class:`glamli_contracts.FeatureAttention` object.

Nullable JSONB, mirroring the existing ``feature_ranking`` / ``learning_curve`` columns.
No backfill: this did not exist when any current row was written, so a legacy row is left
NULL and the frontend falls back to the plain feature-ranking bars.

Revision ID: b7e2f4a9c135
Revises: f5c39a71b0e4
Create Date: 2026-07-27 00:00:00.000000
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'b7e2f4a9c135'
down_revision: str | None = 'f5c39a71b0e4'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        'model_reports',
        sa.Column('feature_attention', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )


def downgrade() -> None:
    op.drop_column('model_reports', 'feature_attention')
