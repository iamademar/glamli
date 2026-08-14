"""Request/response models for the auth endpoints (camelCase on the wire)."""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

MlExpertise = Literal["beginner", "intermediate", "advanced"]


class AnonymousStartRequest(BaseModel):
    """Body of ``POST /api/auth/anonymous``. No identity — only the self-reported
    ml_expertise (defaults if omitted; master §5.8's classifier was withdrawn, so
    this is a static self-report, not an inferred assessment) and an optional
    free-text background note that refines agent tone (see app/agents/tone.py)."""

    model_config = ConfigDict(populate_by_name=True)

    ml_expertise: MlExpertise = Field(default="beginner", alias="mlExpertise")
    ml_experience_note: str | None = Field(
        default=None, max_length=500, alias="mlExperienceNote"
    )


class UpdateMeRequest(BaseModel):
    """Body of ``PATCH /api/auth/me`` — the only currently-editable profile field."""

    model_config = ConfigDict(populate_by_name=True)

    ml_expertise: MlExpertise = Field(alias="mlExpertise")


class UserResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    id: str
    # Always null: participants are anonymous, so these columns are never set.
    email: str | None = None
    name: str | None = None
    ml_expertise: str = Field(serialization_alias="mlExpertise")
    ml_experience_note: str | None = Field(
        default=None, serialization_alias="mlExperienceNote"
    )
    created_at: datetime = Field(serialization_alias="createdAt")
