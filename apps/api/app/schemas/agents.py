"""Request/response models for the EDA Checklist endpoint (master §5.3).

The wire ``EdaChecklistOut`` mirrors the ``glamli_contracts.EdaChecklist`` fields.
The contract validates the agent output; this shapes the HTTP response (camelCase
aliases match the repo convention) AND the persisted ``chat_messages`` content of a
``kind="eda_checklist"`` row, so the frontend has one parse path for both.
"""

from __future__ import annotations

from datetime import datetime
from typing import Literal

from glamli_contracts import EdaChecklist
from pydantic import BaseModel, ConfigDict, Field


class EdaChecklistRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    dataset_id: str = Field(alias="datasetId")
    study_session_id: str = Field(alias="studySessionId")
    task_attempt_id: str | None = Field(default=None, alias="taskAttemptId")
    stage: str | None = None


class EdaChecklistItemOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    key: str
    question: str
    facts: list[str]
    attention: bool = False
    link: str


class EdaChecklistOut(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    version: int = 1
    dataset_id: str = Field(serialization_alias="datasetId")
    file_name: str = Field(serialization_alias="fileName")
    intro: str
    items: list[EdaChecklistItemOut]

    @classmethod
    def from_contract(cls, checklist: EdaChecklist) -> "EdaChecklistOut":
        """The single contract→wire conversion, shared by the endpoint response and
        the persisted message content (they must never drift apart)."""
        return cls(
            version=checklist.version,
            dataset_id=checklist.dataset_id,
            file_name=checklist.file_name,
            intro=checklist.intro,
            items=[
                EdaChecklistItemOut(
                    key=item.key,
                    question=item.question,
                    facts=item.facts,
                    attention=item.attention,
                    link=item.link,
                )
                for item in checklist.items
            ],
        )


class EdaChecklistResponse(BaseModel):
    """The persisted card: its message id (so the frontend injects it under the id
    history rehydrate dedupes by) plus the checklist payload."""

    model_config = ConfigDict(populate_by_name=True)

    message_id: str = Field(serialization_alias="messageId")
    created_at: datetime = Field(serialization_alias="createdAt")
    checklist: EdaChecklistOut


class ChatRequest(BaseModel):
    """One free-text chat turn from the composer. ``datasetId`` is optional — the
    assistant still answers about the workflow before any dataset is loaded."""

    model_config = ConfigDict(populate_by_name=True)

    message: str
    study_session_id: str = Field(alias="studySessionId")
    dataset_id: str | None = Field(default=None, alias="datasetId")
    task_attempt_id: str | None = Field(default=None, alias="taskAttemptId")
    stage: str | None = None
    #: Rendered text of the main panel when the turn was sent, so the assistant can
    #: resolve references to what the participant is looking at. The client strips
    #: raw-data tables before capture. ``max_length`` is a defensive server-side cap (a
    #: client could post any length); it sits just above the client's own 4000-char
    #: limit because the client appends a truncation marker on top of it.
    screen_context: str | None = Field(
        default=None, alias="screenContext", max_length=4096
    )


class ChatResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    reply: str


class ChatMessageOut(BaseModel):
    """One persisted transcript turn, shaped for the chat panel to re-hydrate.

    ``stage`` is the backend stage key (``"upload"``, ``"domain"``, …); the frontend
    maps it to its numeric stage. ``role`` is ``"user"`` | ``"assistant"``. ``kind``
    tells the panel how to render ``content`` — ``"eda_checklist"`` rows carry the
    card's wire JSON instead of markdown."""

    model_config = ConfigDict(populate_by_name=True)

    id: str
    role: str
    stage: str | None = None
    kind: str | None = None
    content: str
    created_at: datetime = Field(serialization_alias="createdAt")


class ChatMessagesResponse(BaseModel):
    """A study session's chat transcript, oldest-first."""

    model_config = ConfigDict(populate_by_name=True)

    messages: list[ChatMessageOut]


class ExploreQuestionsRequest(BaseModel):
    """Ask GLAMLI to generate the Explore follow-up questions for a dataset."""

    model_config = ConfigDict(populate_by_name=True)

    dataset_id: str = Field(alias="datasetId")
    study_session_id: str = Field(alias="studySessionId")
    task_attempt_id: str | None = Field(default=None, alias="taskAttemptId")
    stage: str | None = None


class ExploreQuestionsResponse(BaseModel):
    """Follow-up questions grouped by scope: ``columns`` keyed by column name, ``tiles``
    keyed by tile kind. Each maps to a short list of question strings."""

    model_config = ConfigDict(populate_by_name=True)

    columns: dict[str, list[str]]
    tiles: dict[str, list[str]]


class TypeQuestionsRequest(BaseModel):
    """Ask GLAMLI for the Type-tab follow-up questions for ONE column at ONE type.

    Scoped to a single column and its currently-selected ``weka_type`` because the
    questions describe the controls that cast puts on screen; the frontend caches the
    result per ``(column, type)`` and only calls when the Type tab is opened."""

    model_config = ConfigDict(populate_by_name=True)

    dataset_id: str = Field(alias="datasetId")
    study_session_id: str = Field(alias="studySessionId")
    column: str
    weka_type: str = Field(alias="wekaType")
    task_attempt_id: str | None = Field(default=None, alias="taskAttemptId")
    stage: str | None = None


class TypeQuestionsResponse(BaseModel):
    """The Type-tab follow-up questions — a flat list, already scoped to one column."""

    model_config = ConfigDict(populate_by_name=True)

    questions: list[str]


class ExploreColumnNarrativesRequest(BaseModel):
    """Ask GLAMLI to generate tone-adjusted column descriptions for a dataset,
    shown in the Explore column modal."""

    model_config = ConfigDict(populate_by_name=True)

    dataset_id: str = Field(alias="datasetId")
    study_session_id: str = Field(alias="studySessionId")
    task_attempt_id: str | None = Field(default=None, alias="taskAttemptId")
    stage: str | None = None


class ColumnNarrativeView(BaseModel):
    """One column's Explore narrative split by provenance. ``grounded`` (with its
    ``groundedSource``) is what the user's notes or the column's own values support;
    it is null when nothing is grounded. ``theorized`` is the model's own
    interpretation and is always present."""

    model_config = ConfigDict(populate_by_name=True)

    grounded: str | None = None
    grounded_source: Literal["dictionary", "values"] | None = Field(
        default=None, serialization_alias="groundedSource"
    )
    theorized: str


class ExploreColumnNarrativesResponse(BaseModel):
    """Per-column narratives keyed by column name."""

    model_config = ConfigDict(populate_by_name=True)

    descriptions: dict[str, ColumnNarrativeView]
