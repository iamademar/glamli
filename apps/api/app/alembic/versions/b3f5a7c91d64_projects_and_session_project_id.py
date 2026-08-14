"""projects table and study_sessions.project_id

Revision ID: b3f5a7c91d64
Revises: a7d1e9b30c42
Create Date: 2026-07-03

Projects are the user-facing container for the workflow. One active study
session per project (partial unique index); legacy token-era sessions keep a
NULL project_id.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'b3f5a7c91d64'
down_revision: str | None = 'a7d1e9b30c42'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table('projects',
    sa.Column('id', sa.String(), nullable=False),
    sa.Column('user_id', sa.String(), nullable=False),
    sa.Column('name', sa.String(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.Column('updated_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], name=op.f('fk_projects_user_id_users'), ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id', name=op.f('pk_projects'))
    )
    op.create_index(op.f('ix_projects_user_id'), 'projects', ['user_id'], unique=False)
    op.add_column('study_sessions', sa.Column('project_id', sa.String(), nullable=True))
    op.create_foreign_key(
        op.f('fk_study_sessions_project_id_projects'),
        'study_sessions', 'projects', ['project_id'], ['id'],
    )
    op.create_index(op.f('ix_study_sessions_project_id'), 'study_sessions', ['project_id'], unique=False)
    op.create_index(
        'uq_study_sessions_project_active',
        'study_sessions', ['project_id'],
        unique=True,
        postgresql_where=sa.text("status = 'active'"),
    )


def downgrade() -> None:
    op.drop_index('uq_study_sessions_project_active', table_name='study_sessions')
    op.drop_index(op.f('ix_study_sessions_project_id'), table_name='study_sessions')
    op.drop_constraint(op.f('fk_study_sessions_project_id_projects'), 'study_sessions', type_='foreignkey')
    op.drop_column('study_sessions', 'project_id')
    op.drop_index(op.f('ix_projects_user_id'), table_name='projects')
    op.drop_table('projects')
