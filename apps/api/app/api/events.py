"""Research telemetry batch endpoint (master §11).

Validation against the canonical event schema happens at the request-model layer
(EventBatchRequest -> EventEnvelope); persistence is idempotent. Every session
referenced by the batch must belong to the signed-in user.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_user
from app.db.session import get_session
from app.models.user import User
from app.schemas.events import EventBatchRequest, EventBatchResponse
from app.services import authz, telemetry_service

router = APIRouter(prefix="/api/events", tags=["events"])


@router.post("/batch", response_model=EventBatchResponse)
async def post_event_batch(
    body: EventBatchRequest,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
) -> EventBatchResponse:
    # One check per distinct session id; a batch naming any foreign session is
    # rejected whole (404, same as elsewhere) rather than partially applied.
    for study_session_id in {event.study_session_id for event in body.events}:
        await authz.require_owned_session(session, user, study_session_id)
    result = await telemetry_service.persist_batch(session, body.events)
    return EventBatchResponse(**result)
