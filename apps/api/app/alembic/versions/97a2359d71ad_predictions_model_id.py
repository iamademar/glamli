"""predictions_model_id

Adds a nullable ``model_id`` column to ``predictions``: the leaderboard candidate
(``CandidateResult.model_id``) the participant chose to predict with instead of the
run's selected/best model. Null means the selected model was used (today's only
behavior, preserved as the default). Not a foreign key — it's a semantic id scoped
to the run, same as ``CandidateResult.model_id`` itself.

Revision ID: 97a2359d71ad
Revises: d24cbdcec4c4
Create Date: 2026-07-08
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = '97a2359d71ad'
down_revision: str | None = 'd24cbdcec4c4'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        'predictions',
        sa.Column('model_id', sa.String(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column('predictions', 'model_id')
