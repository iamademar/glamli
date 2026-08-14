"""drop proposal exclusions

Drops ``excluded_columns`` and ``excluded_reasons`` from ``task_framing_proposals``.

The Task Framing agent no longer proposes which columns to keep out of the model —
that is the participant's decision alone, made in the Domain stage. Previously the
agent's proposed exclusions were seeded into the user's selection on arrival, so the
user landed on a page where columns had already been excluded for them.

Only the AGENT's layer is dropped. ``domain_specifications.excluded_columns`` /
``excluded_reasons`` (the user's own choice) and ``experiment_plans.excluded_columns``
(derived from it, and what the executor turns into a WEKA ``Remove`` filter) are
deliberately left untouched.

Data loss: the agent's cached exclusion proposals are discarded. They were never the
user's decision and are recomputed-free (the row is an upserted cache), so nothing the
participant chose is lost. ``downgrade`` re-adds both columns as nullable — the original
``excluded_columns`` was NOT NULL, but a backfill value would be fabricated, so the
weaker constraint is the honest reversal.

Revision ID: d5b8c2e71f43
Revises: c8f3a1b204e9
Create Date: 2026-07-23 00:00:00.000000
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'd5b8c2e71f43'
down_revision: str | None = 'c8f3a1b204e9'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    for column in ('excluded_reasons', 'excluded_columns'):
        op.drop_column('task_framing_proposals', column)


def downgrade() -> None:
    for column in ('excluded_columns', 'excluded_reasons'):
        op.add_column(
            'task_framing_proposals',
            sa.Column(
                column,
                postgresql.JSONB(astext_type=sa.Text()),
                nullable=True,
            ),
        )
