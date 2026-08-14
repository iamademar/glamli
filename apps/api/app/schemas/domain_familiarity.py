"""Request/response models for dataset familiarity (Upload stage, deliberately
simplified re-entry of the withdrawn master §5.8 ``domain_familiarity`` concept
— see app/models/dataset_familiarity.py).

camelCase on the wire matches the repo convention (``schemas/domain.py``):
requests read camelCase via ``Field(alias=...)`` + ``populate_by_name=True``;
responses emit camelCase via ``Field(serialization_alias=...)``.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field

OverallFamiliarity = Literal["familiar", "somewhat_familiar", "unfamiliar"]


class DatasetFamiliarityRequest(BaseModel):
    """Body of ``PUT /api/datasets/{id}/familiarity`` — the user-confirmed
    overall familiarity self-report. Upserted in place (one row per dataset,
    not versioned like the domain specification)."""

    model_config = ConfigDict(populate_by_name=True)

    study_session_id: str = Field(alias="studySessionId")
    overall_familiarity: OverallFamiliarity = Field(alias="overallFamiliarity")
    # Optional free text refining the coarse level above. Defaulted so bodies
    # written before this field existed still validate; capped like the
    # participant's ML-background note (``schemas/auth.py``).
    familiarity_note: str | None = Field(
        default=None, max_length=500, alias="familiarityNote"
    )


class DatasetFamiliarityResponse(BaseModel):
    """The current persisted familiarity snapshot for a dataset."""

    model_config = ConfigDict(populate_by_name=True)

    dataset_id: str = Field(serialization_alias="datasetId")
    overall_familiarity: OverallFamiliarity = Field(serialization_alias="overallFamiliarity")
    # Null when the user left the optional note blank.
    familiarity_note: str | None = Field(
        default=None, serialization_alias="familiarityNote"
    )
