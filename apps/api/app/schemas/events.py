"""Request/response models for the telemetry batch endpoint.

The batch is a list of EventEnvelope (from glamli_study_events — the shared schema
validated against the canonical event-name list).
"""

from __future__ import annotations

from glamli_study_events import EventEnvelope
from pydantic import BaseModel, Field


class EventBatchRequest(BaseModel):
    events: list[EventEnvelope] = Field(min_length=1)


class EventBatchResponse(BaseModel):
    accepted: int = Field(description="Number of events newly inserted")
    duplicates: int = Field(description="Number ignored as already-seen")
    total: int
