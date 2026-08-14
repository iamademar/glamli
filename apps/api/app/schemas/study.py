"""Request/response models for the study-session lifecycle endpoints.

These describe the HTTP boundary (camelCase on the wire) and feed the OpenAPI
document that generates the frontend's api.d.ts. They are distinct from the agent
contracts in glamli_contracts.
"""

from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class SetStageRequest(BaseModel):
    stage: str = Field(description="Target stage key (upload|domain|setup|run|predict|complete)")


class SessionStateResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    id: str
    participant_code: str = Field(serialization_alias="participantCode")
    project_id: str | None = Field(default=None, serialization_alias="projectId")
    condition: str
    dataset_id: str | None = Field(default=None, serialization_alias="datasetId")
    current_stage: str = Field(serialization_alias="currentStage")
    status: str
    started_at: datetime = Field(serialization_alias="startedAt")
    completed_at: datetime | None = Field(default=None, serialization_alias="completedAt")
    resumed: bool = Field(
        default=False,
        serialization_alias="resumed",
        description="True if this start resumed an existing active session",
    )

    @classmethod
    def from_model(cls, study_session, resumed: bool) -> SessionStateResponse:
        return cls(
            id=study_session.id,
            participant_code=study_session.participant_code,
            project_id=study_session.project_id,
            condition=study_session.condition,
            dataset_id=study_session.dataset_id,
            current_stage=study_session.current_stage,
            status=study_session.status,
            started_at=study_session.started_at,
            completed_at=study_session.completed_at,
            resumed=resumed,
        )


class CompleteResponse(BaseModel):
    id: str
    status: str


class ConditionRunResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    id: str
    study_session_id: str = Field(serialization_alias="studySessionId")
    condition: str
    status: str


class TaskAttemptResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    id: str
    condition_run_id: str = Field(serialization_alias="conditionRunId")
    task_code: str = Field(serialization_alias="taskCode")
    status: str
