"""Request/response models for the project endpoints (camelCase on the wire)."""

from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, ConfigDict, Field


class CreateProjectRequest(BaseModel):
    name: str = Field(min_length=1, max_length=200)


class ProjectResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    id: str
    name: str
    created_at: datetime = Field(serialization_alias="createdAt")
    updated_at: datetime = Field(serialization_alias="updatedAt")


class ProjectListItem(ProjectResponse):
    # From the project's active session; null when the last session was completed
    # (opening the project then starts a fresh one at upload).
    current_stage: str | None = Field(default=None, serialization_alias="currentStage")
    session_status: str | None = Field(default=None, serialization_alias="sessionStatus")


class ProjectListResponse(BaseModel):
    projects: list[ProjectListItem]
