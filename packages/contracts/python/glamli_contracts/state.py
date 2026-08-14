"""The LangGraph shared workflow state (master plan §6).

Agents do not converse freely; they write validated objects into this shared
state. Nested agent outputs are stored as ``dict`` here (validated against the
models in agents.py at the hand-off boundary) so the graph state stays
serialisable. Field definitions are verbatim from master §6.
"""

from __future__ import annotations

from typing import TypedDict


class GLAMLIState(TypedDict):
    study_session_id: str
    condition_run_id: str
    participant_code: str
    stage: str

    dataset_id: str | None
    dataset_schema: dict | None

    problem_specification: dict | None
    data_analysis_report: dict | None
    experiment_plan: dict | None
    model_run_id: str | None
    model_report: dict | None

    last_error: dict | None
    recovery_attempts: int

    expertise_assessment_id: str | None
    ml_expertise: str | None
    domain_familiarity: str | None
    expertise_confidence: float | None
    explanation_level: str | None
    language_policy_version: str | None

    direct_satisfaction_rating: int | None
    explanation_level_rating: int | None
