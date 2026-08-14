"""Import all ORM models so Alembic autogenerate and Base.metadata see them.

Anything that needs the full table set (migrations, create_all in tests) should
import this package.
"""

from app.db.base import Base
from app.models.agent_outputs import ChatMessage
from app.models.agent_telemetry import AgentRun, LlmCall, ToolCall
from app.models.column_description_draft import ColumnDescriptionDraft
from app.models.dataset import Dataset, DatasetVersion
from app.models.dataset_familiarity import DatasetFamiliarity
from app.models.domain import DomainSpecification
from app.models.experiment_plan import ExperimentPlan
from app.models.explore_column_narrative_draft import ExploreColumnNarrativeDraft
from app.models.model_run import CandidateResult, ModelReport, ModelRun
from app.models.participant import Participant, ParticipantIdentity
from app.models.prediction import ConfidenceProbe, Prediction
from app.models.project import Project
from app.models.recovery_attempt import RecoveryAttempt
from app.models.study import ConditionRun, StudySession, TaskAttempt
from app.models.task_framing_proposal import TaskFramingProposal
from app.models.telemetry import UiEvent
from app.models.user import AuthSession, User
from app.models.versions import ApplicationVersion, PromptVersion

__all__ = [
    "AgentRun",
    "ApplicationVersion",
    "AuthSession",
    "Base",
    "CandidateResult",
    "ChatMessage",
    "ColumnDescriptionDraft",
    "ConditionRun",
    "ConfidenceProbe",
    "Dataset",
    "DatasetFamiliarity",
    "DatasetVersion",
    "DomainSpecification",
    "ExperimentPlan",
    "ExploreColumnNarrativeDraft",
    "LlmCall",
    "ModelReport",
    "ModelRun",
    "Participant",
    "ParticipantIdentity",
    "Prediction",
    "Project",
    "PromptVersion",
    "RecoveryAttempt",
    "StudySession",
    "TaskAttempt",
    "TaskFramingProposal",
    "ToolCall",
    "UiEvent",
    "User",
]
