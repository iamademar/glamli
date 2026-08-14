"""nullable_user_identity

Makes ``users.email``, ``users.name`` and ``users.password_hash`` nullable so an
anonymous study participant (``settings.study_mode``) can exist as a ``User`` row
with no identity — same row shape and ``participant_code`` FK anchoring as a real
account, minus email/name/password. The unique ``ix_users_email`` index is
untouched; Postgres permits many NULLs under a unique index, so any number of
anonymous users coexist. Real accounts still supply all three.

The downgrade re-imposes NOT NULL and will fail if any anonymous rows exist
(expected — you cannot revert to a PII-required schema while anonymous
participants are present).

Revision ID: e7b2f9a04c31
Revises: a8cc7e842eb2
Create Date: 2026-07-16 00:00:00.000000
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'e7b2f9a04c31'
down_revision: str | None = 'a8cc7e842eb2'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.alter_column('users', 'email', existing_type=sa.String(), nullable=True)
    op.alter_column('users', 'name', existing_type=sa.String(), nullable=True)
    op.alter_column('users', 'password_hash', existing_type=sa.String(), nullable=True)


def downgrade() -> None:
    op.alter_column('users', 'password_hash', existing_type=sa.String(), nullable=False)
    op.alter_column('users', 'name', existing_type=sa.String(), nullable=False)
    op.alter_column('users', 'email', existing_type=sa.String(), nullable=False)
