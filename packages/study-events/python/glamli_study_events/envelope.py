"""The research telemetry event envelope (master plan §11).

Every research event the frontend emits and the backend persists uses this
shape. The backend stamps ``server_timestamp`` on receipt; the client provides
everything else. ``name`` is validated against the canonical event-name list.

Field names are camelCase on the wire (matching the master-plan event structure
and the TypeScript Zod schema) via ``alias``; Python code uses snake_case.
"""

from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field, field_validator

from .names import EVENT_NAMES


class EventEnvelope(BaseModel):
    """A single research telemetry event.

    Populated by ``model_validate`` from the JSON the client sends. The backend
    sets ``server_timestamp`` after validation (it is optional on input).
    """

    model_config = ConfigDict(populate_by_name=True, extra="forbid")

    event_id: str = Field(alias="eventId")
    event_version: int = Field(default=1, alias="eventVersion")
    participant_code: str = Field(alias="participantCode")
    study_session_id: str = Field(alias="studySessionId")
    condition_run_id: str | None = Field(default=None, alias="conditionRunId")
    task_attempt_id: str | None = Field(default=None, alias="taskAttemptId")
    condition: str = Field(alias="condition")
    task_code: str | None = Field(default=None, alias="taskCode")
    stage: str | None = Field(default=None, alias="stage")
    agent_role: str | None = Field(default=None, alias="agentRole")
    name: str = Field(alias="name")
    client_timestamp: datetime = Field(alias="clientTimestamp")
    server_timestamp: datetime | None = Field(default=None, alias="serverTimestamp")
    client_sequence: int = Field(alias="clientSequence")
    entity_id: str | None = Field(default=None, alias="entityId")
    payload: dict = Field(default_factory=dict, alias="payload")

    @field_validator("name")
    @classmethod
    def _name_must_be_known(cls, value: str) -> str:
        if value not in EVENT_NAMES:
            raise ValueError(
                f"unknown event name {value!r}; not in the canonical event list"
            )
        return value
