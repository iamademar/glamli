"""Request/response models for the Predict stage (plan 10, master §8 Stage 5).

Two surfaces:

* ``POST /api/predictions`` — score one case against a completed run's selected
  model, or an optionally chosen candidate from its leaderboard, and return the
  verified result plus a plain-language explanation.
* ``POST /api/confidence-probes`` — record the participant's trust-calibration and
  action responses (recording one unlocks Predict→Complete).

camelCase on the wire matches the repo convention: requests read camelCase via
``Field(alias=...)`` + ``populate_by_name=True``; responses emit camelCase via
``Field(serialization_alias=...)``.
"""

from __future__ import annotations

from typing import Any

from pydantic import BaseModel, ConfigDict, Field


class PredictionRequest(BaseModel):
    """Body of ``POST /api/predictions``. ``inputs`` maps plain attribute name → value
    (the frontend strips its field-key prefix before sending). ``modelId`` optionally
    names which of the run's trained candidates to predict with (the leaderboard's
    semantic id, e.g. ``ensemble``); omitted, it defaults to the run's selected/best
    model. Either way the client never names a raw WEKA model — the server resolves
    ``modelId`` to the candidate's persisted ``weka_model_name`` and rejects an id
    that doesn't belong to this run or that failed to train."""

    model_config = ConfigDict(populate_by_name=True)

    study_session_id: str = Field(alias="studySessionId")
    dataset_id: str = Field(alias="datasetId")
    model_run_id: str = Field(alias="modelRunId")
    inputs: dict[str, Any]
    target_column: str | None = Field(default=None, alias="targetColumn")
    task_attempt_id: str | None = Field(default=None, alias="taskAttemptId")
    model_id: str | None = Field(default=None, alias="modelId")


class PredictionResponse(BaseModel):
    """The verified prediction projected to the wire. Exactly one of
    ``predictedClass`` / ``predictedValue`` is meaningful (nominal vs numeric target);
    ``distribution``/``confidence`` are present for a nominal target only. ``modelId``
    is the resolved candidate that actually produced the prediction (the requested
    one, or the run's selected model when none was requested).

    ``signals`` and ``flipHints`` are the deterministic evidence behind the answer —
    respectively a list of ``glamli_contracts.PredictionSignal`` and ``FlipHint``,
    passed through verbatim in the camelCase shape those contracts dump (the same
    treatment ``ModelReportResponse.feature_attention`` gets, so the wire stays in
    lockstep with the contract without a second schema to maintain). Both default to
    empty: the run may have no ``feature_attention`` to derive from, and an empty list
    simply means the frontend omits that panel."""

    model_config = ConfigDict(populate_by_name=True)

    id: str
    model_run_id: str = Field(serialization_alias="modelRunId")
    model_id: str | None = Field(serialization_alias="modelId")
    predicted_class: str | None = Field(serialization_alias="predictedClass")
    predicted_value: float | None = Field(serialization_alias="predictedValue")
    distribution: dict[str, float] | None
    confidence: float | None
    explanation: dict[str, Any] | None
    signals: list[dict[str, Any]] = Field(default_factory=list)
    flip_hints: list[dict[str, Any]] = Field(
        default_factory=list, serialization_alias="flipHints"
    )


class ConfidenceProbeRequest(BaseModel):
    """Body of ``POST /api/confidence-probes`` — the trust-calibration + action answers."""

    model_config = ConfigDict(populate_by_name=True)

    study_session_id: str = Field(alias="studySessionId")
    prediction_id: str | None = Field(default=None, alias="predictionId")
    confidence_rating: str = Field(alias="confidenceRating")
    action_choice: str | None = Field(default=None, alias="actionChoice")


class ConfidenceProbeResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    id: str
    study_session_id: str = Field(serialization_alias="studySessionId")
    prediction_id: str | None = Field(serialization_alias="predictionId")
    confidence_rating: str = Field(serialization_alias="confidenceRating")
    action_choice: str | None = Field(serialization_alias="actionChoice")
