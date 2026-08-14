"""candidate_result_model_card

Adds two nullable JSONB columns to ``candidate_results`` for the Model Card feature:

* ``residual_summary`` — the per-candidate regression residual diagnostic (from
  ``weka_diag_residuals``), now computed for every non-baseline regression candidate
  (not just the selected one) so the Model Card can answer "where is it wrong" for
  every leaderboard row, not only the winner.
* ``model_card`` — the cached, validated ``ModelCard`` payload for this candidate.
  Generated once on first request and reused thereafter, since the underlying facts
  never change once the run has completed.

Both nullable: classification runs and the baseline candidate leave ``residual_summary``
null, and ``model_card`` is null until first requested. Existing rows are unaffected.

Revision ID: d24cbdcec4c4
Revises: 1a646994b7a5
Create Date: 2026-07-08
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'd24cbdcec4c4'
down_revision: str | None = '1a646994b7a5'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        'candidate_results',
        sa.Column('residual_summary', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )
    op.add_column(
        'candidate_results',
        sa.Column('model_card', postgresql.JSONB(astext_type=sa.Text()), nullable=True),
    )


def downgrade() -> None:
    op.drop_column('candidate_results', 'model_card')
    op.drop_column('candidate_results', 'residual_summary')
