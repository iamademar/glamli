"""explore analyst tables (chat_messages, data_findings)

Revision ID: f845c3c5f930
Revises: c1d04a9e7f10
Create Date: 2026-06-26 18:20:35.445027

Note: an earlier version of this migration also created four expertise-calibration
tables (expertise_assessments, expertise_evidence, response_adaptation_events,
participant_explanation_preferences) and a ``language_policy_version`` column on
data_findings. That feature was removed — agents now assume the user has no ML
background — so this migration creates only the two tables that remain.
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'f845c3c5f930'
down_revision: str | None = 'c1d04a9e7f10'
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table('chat_messages',
    sa.Column('id', sa.String(), nullable=False),
    sa.Column('study_session_id', sa.String(), nullable=False),
    sa.Column('task_attempt_id', sa.String(), nullable=True),
    sa.Column('condition_run_id', sa.String(), nullable=True),
    sa.Column('participant_code', sa.String(), nullable=True),
    sa.Column('role', sa.String(), nullable=False),
    sa.Column('stage', sa.String(), nullable=True),
    sa.Column('agent_role', sa.String(), nullable=True),
    sa.Column('kind', sa.String(), nullable=True),
    sa.Column('question_id', sa.String(), nullable=True),
    sa.Column('content', sa.Text(), nullable=False),
    sa.Column('client_sequence', sa.Integer(), nullable=True),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['study_session_id'], ['study_sessions.id'], name=op.f('fk_chat_messages_study_session_id_study_sessions')),
    sa.PrimaryKeyConstraint('id', name=op.f('pk_chat_messages'))
    )
    op.create_index(op.f('ix_chat_messages_participant_code'), 'chat_messages', ['participant_code'], unique=False)
    op.create_index(op.f('ix_chat_messages_question_id'), 'chat_messages', ['question_id'], unique=False)
    op.create_index(op.f('ix_chat_messages_study_session_id'), 'chat_messages', ['study_session_id'], unique=False)
    op.create_index(op.f('ix_chat_messages_task_attempt_id'), 'chat_messages', ['task_attempt_id'], unique=False)
    op.create_table('data_findings',
    sa.Column('id', sa.String(), nullable=False),
    sa.Column('study_session_id', sa.String(), nullable=False),
    sa.Column('task_attempt_id', sa.String(), nullable=True),
    sa.Column('dataset_id', sa.String(), nullable=True),
    sa.Column('agent_run_id', sa.String(), nullable=True),
    sa.Column('title', sa.String(), nullable=False),
    sa.Column('observation', sa.Text(), nullable=False),
    sa.Column('evidence', sa.Text(), nullable=False),
    sa.Column('implication', sa.Text(), nullable=True),
    sa.Column('importance', sa.String(), nullable=False),
    sa.Column('finding_type', sa.String(), nullable=False),
    sa.Column('requires_user_decision', sa.Boolean(), nullable=False),
    sa.Column('prompt_version', sa.String(), nullable=True),
    sa.Column('ordinal', sa.Integer(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['study_session_id'], ['study_sessions.id'], name=op.f('fk_data_findings_study_session_id_study_sessions')),
    sa.PrimaryKeyConstraint('id', name=op.f('pk_data_findings'))
    )
    op.create_index(op.f('ix_data_findings_dataset_id'), 'data_findings', ['dataset_id'], unique=False)
    op.create_index(op.f('ix_data_findings_study_session_id'), 'data_findings', ['study_session_id'], unique=False)
    op.create_index(op.f('ix_data_findings_task_attempt_id'), 'data_findings', ['task_attempt_id'], unique=False)


def downgrade() -> None:
    op.drop_index(op.f('ix_data_findings_task_attempt_id'), table_name='data_findings')
    op.drop_index(op.f('ix_data_findings_study_session_id'), table_name='data_findings')
    op.drop_index(op.f('ix_data_findings_dataset_id'), table_name='data_findings')
    op.drop_table('data_findings')
    op.drop_index(op.f('ix_chat_messages_task_attempt_id'), table_name='chat_messages')
    op.drop_index(op.f('ix_chat_messages_study_session_id'), table_name='chat_messages')
    op.drop_index(op.f('ix_chat_messages_question_id'), table_name='chat_messages')
    op.drop_index(op.f('ix_chat_messages_participant_code'), table_name='chat_messages')
    op.drop_table('chat_messages')
