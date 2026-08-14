"""Assistant chat endpoint (master §5, §11).

``POST /api/chat`` answers one free-text turn from the persistent chat composer. The
reply is returned in one response (no SSE — the frontend fake-streams it). When a
``datasetId`` is supplied the assistant grounds its answer in verified WEKA facts;
without one it helps with the workflow generally. The narration tone is resolved
per-participant from ``User.ml_expertise`` (see ``app.agents.tone``).
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.agents.llm import LLMNotConfigured
from app.api.deps import get_current_user
from app.db.session import get_session
from app.models.agent_outputs import ChatMessage
from app.models.user import User
from app.schemas.agents import (
    ChatMessageOut,
    ChatMessagesResponse,
    ChatRequest,
    ChatResponse,
)
from app.services import (
    assistant_chat_service,
    authz,
    weka_mcp,
)

# Kinds that are conversational chat bubbles. Calibration answers are stored in the
# same table but are not part of the chat panel, so they are excluded here. "welcome"
# is the stage-entry welcome seeded at session start (study_service.UPLOAD_WELCOME_TEXT);
# "eda_checklist" rows carry the checklist card's wire JSON; "orientation" is the
# retired prose narration, kept so old sessions still rehydrate as plain text.
_PANEL_KINDS = ("chat", "orientation", "welcome", "eda_checklist")

router = APIRouter(prefix="/api/chat", tags=["agents"])

# A separate router so the transcript list lives at a clean REST path
# (``GET /api/chat-messages``) rather than under the single-turn ``/api/chat`` POST.
history_router = APIRouter(prefix="/api/chat-messages", tags=["agents"])


@history_router.get("", response_model=ChatMessagesResponse)
async def list_chat_messages(
    study_session_id: str = Query(..., alias="studySessionId"),
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ChatMessagesResponse:
    """Return a session's chat transcript (chat + orientation), oldest-first.

    Lets the frontend re-hydrate the chat panel after a browser refresh — the turns
    are already persisted by the chat and orientation services; this is the read-back
    the panel was missing."""
    await authz.require_owned_session(session, user, study_session_id)

    rows = (
        await session.execute(
            select(ChatMessage)
            .where(
                ChatMessage.study_session_id == study_session_id,
                ChatMessage.kind.in_(_PANEL_KINDS),
            )
            .order_by(ChatMessage.created_at.asc(), ChatMessage.id.asc())
        )
    ).scalars().all()

    return ChatMessagesResponse(
        messages=[
            ChatMessageOut(
                id=row.id,
                role=row.role,
                stage=row.stage,
                kind=row.kind,
                content=row.content,
                created_at=row.created_at,
            )
            for row in rows
        ]
    )


@router.post("", response_model=ChatResponse)
async def create_chat_message(
    body: ChatRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> ChatResponse:
    message = body.message.strip()
    if not message:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail="message is empty")

    study_session = await authz.require_owned_session(session, user, body.study_session_id)

    # The dataset is optional context. If an id is given but the dataset is missing,
    # not ready, or not the caller's own, fall back to answering without facts rather
    # than failing the turn — the user can still ask the assistant about the workflow.
    dataset = None
    if body.dataset_id:
        try:
            candidate = await authz.require_owned_dataset(session, user, body.dataset_id)
        except HTTPException:
            candidate = None
        if candidate is not None and candidate.status == "ready":
            dataset = candidate

    try:
        reply = await assistant_chat_service.answer_chat(
            session,
            message=message,
            study_session_id=body.study_session_id,
            dataset=dataset,
            task_attempt_id=body.task_attempt_id,
            participant_code=study_session.participant_code,
            stage=body.stage or "upload",
            screen_context=body.screen_context,
        )
    except LLMNotConfigured as exc:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, detail="assistant model not configured"
        ) from exc
    except weka_mcp.WekaMcpError as exc:
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail=str(exc)) from exc
    except assistant_chat_service.AssistantChatError as exc:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail=f"the assistant could not produce a reply: {exc}",
        ) from exc

    return ChatResponse(reply=reply)
