"""prediction signals + flip hints

Adds ``predictions.signals`` and ``predictions.flip_hints`` — the deterministic
per-prediction evidence the Predict page shows beside the Results Explainer narrative.
``signals`` is a list of :class:`glamli_contracts.PredictionSignal` (which of the
submitted values sit in training bins that over- or under-represent the predicted class);
``flip_hints`` is a list of :class:`glamli_contracts.FlipHint` (single-cell changes that
WEKA confirmed produce a different label when the row is re-scored).

Nullable JSONB, mirroring ``model_reports.feature_attention``. No backfill: both are
derived from the run's ``feature_attention``, which is itself NULL on runs predating the
§05 derivation, so a legacy prediction row is left NULL and the frontend simply omits
the two panels.

Revision ID: c93a17e5d208
Revises: b7e2f4a9c135
Create Date: 2026-08-12 00:00:00.000000
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'c93a17e5d208'
down_revision: str | None = 'b7e2f4a9c135'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        'predictions',
        sa.Column('signals', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )
    op.add_column(
        'predictions',
        sa.Column('flip_hints', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )


def downgrade() -> None:
    op.drop_column('predictions', 'flip_hints')
    op.drop_column('predictions', 'signals')
