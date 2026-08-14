"""Agent-output transcript table for the Explore/Orientation slice
(plan 06, master §5.3, §11).

``chat_messages`` is the **consented transcript store** (master §11, §16). Raw
participant text lives here and *only* here; the agent telemetry tables
(``agent_runs``/``llm_calls``/``tool_calls``) never store answer/prompt text. The
``kind``/``question_id`` columns are generic transcript columns — the Dataset
Orientation agent writes its novice welcome here as ``kind="orientation"``.

All ids are pseudonymous; no participant identity column appears (master §16). The
agents' tone adapts to the user's self-reported ``ml_expertise`` (a static 3-way
lookup, see ``app/agents/tone.py``) — there is no LLM-driven expertise classifier
(the original calibration tables stay removed).
"""

from __future__ import annotations

from datetime import datetime

from sqlalchemy import (
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class ChatMessage(Base):
    """A transcript turn — chat, agent narration, or a calibration answer.

    The consented research transcript store (master §11). ``kind`` distinguishes a
    calibration answer (which the classifier reads) from ordinary chat and from
    agent narration (e.g. the dataset orientation)."""

    __tablename__ = "chat_messages"

    # At most one stage-entry welcome per (session, stage) — the atomic guarantee that
    # the Upload/Domain welcome is seeded exactly once even under a concurrent or
    # double POST (the service's existence pre-check is only a fast path; this is the
    # correctness backstop). Partial index → only ``kind='welcome'`` rows are
    # constrained, leaving ordinary chat/orientation/calibration turns unaffected.
    __table_args__ = (
        Index(
            "uq_chat_messages_welcome_per_stage",
            "study_session_id",
            "stage",
            unique=True,
            postgresql_where=text("kind = 'welcome'"),
        ),
    )

    id: Mapped[str] = mapped_column(String, primary_key=True)  # msg_…
    study_session_id: Mapped[str] = mapped_column(
        ForeignKey("study_sessions.id"), index=True
    )
    task_attempt_id: Mapped[str | None] = mapped_column(String, index=True, nullable=True)
    condition_run_id: Mapped[str | None] = mapped_column(String, nullable=True)
    participant_code: Mapped[str | None] = mapped_column(String, index=True, nullable=True)
    role: Mapped[str] = mapped_column(String)  # user | assistant | system
    stage: Mapped[str | None] = mapped_column(String, nullable=True)
    agent_role: Mapped[str | None] = mapped_column(String, nullable=True)
    # chat | calibration_answer | orientation | welcome
    kind: Mapped[str | None] = mapped_column(String, nullable=True)
    # Q1..Q4 for calibration answers (master §8); null otherwise.
    question_id: Mapped[str | None] = mapped_column(String, index=True, nullable=True)
    content: Mapped[str] = mapped_column(Text)
    client_sequence: Mapped[int | None] = mapped_column(Integer, nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
