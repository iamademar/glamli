"""review_diagnostics

Adds the post-training review-checklist columns captured by the deterministic executor:

* ``candidate_results.cv_variation`` — per-fold cross-validation spread (review item 2);
* ``candidate_results.residual_points`` — sampled actual/predicted/residual cloud for the
  regression error plot (review item 3);
* ``model_reports.feature_ranking`` — InfoGain feature ranking over the training columns
  (review item 5 — learned features / leakage);
* ``model_reports.learning_curve`` — CV metric vs training-set size for the selected model
  (review item 5 — overfitting);
* ``model_reports.diagnostics`` — captured winner threshold/PR/calibration curves (review
  item 6 — threshold / probability quality).

All nullable JSONB, mirroring the existing ``raw_evaluation`` / ``residual_summary``
columns. No backfill: these did not exist when any current row was written, so a legacy
row is left NULL and the modal degrades gracefully (the section is simply omitted).

Revision ID: a3e7c9d15f20
Revises: d5b8c2e71f43
Create Date: 2026-07-24 00:00:00.000000
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'a3e7c9d15f20'
down_revision: str | None = 'd5b8c2e71f43'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    for column in ('cv_variation', 'residual_points'):
        op.add_column(
            'candidate_results',
            sa.Column(column, postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        )
    for column in ('feature_ranking', 'learning_curve', 'diagnostics'):
        op.add_column(
            'model_reports',
            sa.Column(column, postgresql.JSONB(astext_type=sa.Text()), nullable=True),
        )


def downgrade() -> None:
    for column in ('diagnostics', 'learning_curve', 'feature_ranking'):
        op.drop_column('model_reports', column)
    for column in ('residual_points', 'cv_variation'):
        op.drop_column('candidate_results', column)
