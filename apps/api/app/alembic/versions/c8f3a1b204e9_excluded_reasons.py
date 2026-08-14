"""excluded_reasons

Adds ``excluded_reasons`` to both ``task_framing_proposals`` and
``domain_specifications``: one ``{column, reason}`` entry per column already listed in
``excluded_columns``, so the Domain stage can show *why* a column was excluded from the
model (identifier / join key / not predictive), not just that it was. Mirrors the earlier
``possible_leakage_reasons`` migration.

No backfill: this field did not exist when any current row was written. Left NULL, the
services fall back to an empty list for a legacy row (mirrors how ``excluded_columns``
itself is defaulted in ``to_response``).

Revision ID: c8f3a1b204e9
Revises: b1d7e9f4a2c3
Create Date: 2026-07-21 00:00:00.000000
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'c8f3a1b204e9'
down_revision: str | None = 'b1d7e9f4a2c3'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    for table in ('task_framing_proposals', 'domain_specifications'):
        op.add_column(
            table,
            sa.Column(
                'excluded_reasons',
                postgresql.JSONB(astext_type=sa.Text()),
                nullable=True,
            ),
        )


def downgrade() -> None:
    for table in ('domain_specifications', 'task_framing_proposals'):
        op.drop_column(table, 'excluded_reasons')
