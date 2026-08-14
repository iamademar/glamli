"""one welcome per (study_session, stage) — partial unique index on chat_messages

Revision ID: b7e1a2c3d4f5
Revises: 0214efa17789
Create Date: 2026-06-30 00:00:00.000000

The Upload/Domain stage-entry welcome is seeded into ``chat_messages`` (``kind='welcome'``)
on first entry. The service's existence pre-check is non-atomic, so a concurrent or double
POST could seed two welcomes for the same stage (the Domain-welcome duplicate bug). This
adds the atomic backstop: a partial unique index on ``(study_session_id, stage)`` where
``kind='welcome'``, so at most one welcome per stage can ever exist.

``upgrade`` first de-duplicates any welcomes already in the table (keeping the earliest row
per ``(study_session_id, stage)``) so the unique index can be created on a dirty DB.
``downgrade`` drops the index (the deleted duplicate rows are not restored).
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'b7e1a2c3d4f5'
down_revision: str | None = '0214efa17789'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Drop pre-existing duplicate welcomes (from the bug) so the unique index can build.
    # Keep the earliest row per (study_session_id, stage); ``id`` breaks created_at ties.
    op.execute(
        sa.text(
            """
            DELETE FROM chat_messages c
            USING chat_messages keep
            WHERE c.kind = 'welcome'
              AND keep.kind = 'welcome'
              AND c.study_session_id = keep.study_session_id
              AND c.stage IS NOT DISTINCT FROM keep.stage
              AND (c.created_at, c.id) > (keep.created_at, keep.id)
            """
        )
    )
    op.create_index(
        'uq_chat_messages_welcome_per_stage',
        'chat_messages',
        ['study_session_id', 'stage'],
        unique=True,
        postgresql_where=sa.text("kind = 'welcome'"),
    )


def downgrade() -> None:
    op.drop_index('uq_chat_messages_welcome_per_stage', table_name='chat_messages')
