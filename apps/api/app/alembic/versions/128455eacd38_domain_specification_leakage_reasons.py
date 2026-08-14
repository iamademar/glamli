"""domain_specification_leakage_reasons

Adds ``possible_leakage_reasons`` to ``domain_specifications``: one ``{column,
reason}`` entry per column already listed in ``possible_leakage_columns``, so the
Domain stage's "Check leakage" pill can show why a column was flagged, not just
that it was.

No backfill: this field did not exist when any current row was written. Left NULL,
the service falls back to an empty list for a legacy row (mirrors how
``possible_leakage_columns`` itself is nullable and defaulted in
``domain_spec_service.to_response``).

Revision ID: 128455eacd38
Revises: 238ee5328b36
Create Date: 2026-07-11 03:21:13.355896
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = '128455eacd38'
down_revision: str | None = '238ee5328b36'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        'domain_specifications',
        sa.Column(
            'possible_leakage_reasons',
            postgresql.JSONB(astext_type=sa.Text()),
            nullable=True,
        ),
    )


def downgrade() -> None:
    op.drop_column('domain_specifications', 'possible_leakage_reasons')
