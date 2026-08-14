"""Study-session lifecycle: start/resume/complete, condition runs, task attempts.

Resume rule: opening a project that already has an active session returns that
session (restoring ``current_stage``) rather than creating a new one (Plan 03
"session resume"). The participant row is created when the anonymous session
starts (its code is the user's id); ``_ensure_participant`` keeps creation
idempotent.
"""

from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core import ids
from app.core.time import utc_now
from app.models.agent_outputs import ChatMessage
from app.models.participant import Participant
from app.models.project import Project
from app.models.study import ConditionRun, StudySession, TaskAttempt
from app.workflow.state_machine import WorkflowState, validate_transition

# Sessions created via projects all run the full GLAMLI condition — the study's
# condition assignment machinery is not exposed in the product flow.
DEFAULT_CONDITION = "GLAMLI"

# The Upload-stage welcome, seeded as the first assistant turn when a session is
# created so it persists in the thread (loaded back by GET /api/chat-messages)
# rather than being re-typed by the front end on every visit. This constant is the
# sole source of truth for the text: the web client's STATIC_INTROS in
# apps/web/src/features/assistant/stageIntros.ts has no entry for stage 1 precisely
# because the backend seeds it.
UPLOAD_WELCOME_TEXT = (
    "Hi! I'm here to help you build a machine-learning model, no code required. "
    "Let's start by getting your data in.\n\n"
    "Drop a CSV into the upload area, and I'll take a quick look and tell you "
    "what I see."
)


async def _ensure_participant(session: AsyncSession, participant_code: str) -> None:
    existing = await session.scalar(
        select(Participant).where(Participant.participant_code == participant_code)
    )
    if existing is None:
        session.add(
            Participant(id=ids.new_participant_id(), participant_code=participant_code)
        )


async def _create_session(
    session: AsyncSession,
    *,
    participant_code: str,
    condition: str,
    dataset_id: str | None,
    project_id: str | None = None,
) -> StudySession:
    await _ensure_participant(session, participant_code)
    study_session = StudySession(
        id=ids.new_session_id(),
        participant_code=participant_code,
        project_id=project_id,
        condition=condition,
        dataset_id=dataset_id,
        current_stage="upload",
        status="active",
        application_version=settings.application_version,
        prompt_version=settings.prompt_version,
    )
    session.add(study_session)
    # Flush so the new study_session row exists for the welcome's foreign key before
    # we add it (both still commit atomically below).
    await session.flush()
    # Seed the Upload welcome as the first assistant turn so it lives in the thread
    # (re-hydrated on refresh) instead of being re-streamed from the front end every
    # visit. Only on creation — a resumed session keeps its single existing welcome.
    # kind="welcome" (a distinct chat-panel kind from the dataset orientation) so
    # GET /api/chat-messages includes it (see _PANEL_KINDS).
    session.add(
        ChatMessage(
            id=ids.new_chat_message_id(),
            study_session_id=study_session.id,
            participant_code=participant_code,
            role="assistant",
            stage="upload",
            agent_role="upload_welcome",
            kind="welcome",
            content=UPLOAD_WELCOME_TEXT,
        )
    )
    await session.commit()
    await session.refresh(study_session)
    return study_session


async def start_or_resume_project_session(
    session: AsyncSession, project: Project
) -> tuple[StudySession, bool]:
    """Return (study_session, resumed) for a project. Resume is scoped to the
    project's single active session; a completed project gets a fresh session."""
    active = await session.scalar(
        select(StudySession).where(
            StudySession.project_id == project.id,
            StudySession.status == "active",
        )
    )
    if active is not None:
        return active, True
    created = await _create_session(
        session,
        participant_code=project.user_id,
        condition=DEFAULT_CONDITION,
        dataset_id=None,
        project_id=project.id,
    )
    return created, False


async def get_session_by_id(session: AsyncSession, session_id: str) -> StudySession | None:
    return await session.get(StudySession, session_id)


async def complete_session(session: AsyncSession, study_session: StudySession) -> StudySession:
    study_session.status = "completed"
    study_session.completed_at = utc_now()
    await session.commit()
    await session.refresh(study_session)
    return study_session


async def set_session_stage(
    session: AsyncSession, study_session: StudySession, target_stage: str
) -> StudySession:
    """Validate and persist a stage transition.

    Only the transition *edge* is validated (a legal single-step move per
    ALLOWED_TRANSITIONS) — artefact gating (task_type, trained model, etc.) is
    skipped because those flags arrive in later slices (07-09) and the client is
    the demo authority for forward flow today. Illegal skips (e.g. upload->run)
    and unknown stages still raise IllegalTransition. Backward moves are always
    allowed.
    """
    state = WorkflowState(current_stage=study_session.current_stage)
    validate_transition(state, target_stage, enforce_gates=False)
    study_session.current_stage = target_stage
    await session.commit()
    await session.refresh(study_session)
    return study_session


# --- Condition runs -----------------------------------------------------------

async def get_condition_run(session: AsyncSession, condition_run_id: str) -> ConditionRun | None:
    return await session.get(ConditionRun, condition_run_id)


async def set_condition_run_status(
    session: AsyncSession, run: ConditionRun, status: str
) -> ConditionRun:
    run.status = status
    if status == "active" and run.started_at is None:
        run.started_at = utc_now()
    if status == "completed":
        run.completed_at = utc_now()
    await session.commit()
    await session.refresh(run)
    return run


# --- Task attempts ------------------------------------------------------------

async def get_task_attempt(session: AsyncSession, task_attempt_id: str) -> TaskAttempt | None:
    return await session.get(TaskAttempt, task_attempt_id)


async def set_task_attempt_status(
    session: AsyncSession, task: TaskAttempt, status: str
) -> TaskAttempt:
    task.status = status
    if status == "active" and task.started_at is None:
        task.started_at = utc_now()
    if status in {"completed", "abandoned"}:
        task.completed_at = utc_now()
    await session.commit()
    await session.refresh(task)
    return task
