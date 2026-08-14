"""Role definitions: each agent's tool allowlist and active stages (master §5).

Every role-specialised agent has a *separate* tool allowlist; an agent may call
only the WEKA MCP tools its role grants (master §5). This module is the single
source of truth for those allowlists, consumed by :mod:`app.agents.mcp_tools`
(which enforces them) and the prompt loader.

Two invariants, both load-bearing for the study's safety story (master §10.1):

1. The path-exposing tools (``weka_upload_dataset``, ``weka_download_model``,
   ``weka_import_model``) are in :data:`NEVER_ALLOWED` and appear in no role's
   allowlist. FastAPI performs the upload itself with a server-controlled path.
2. The Results Explainer normally receives a validated ``ModelReport`` rather than
   calling tools; it gets only read-only diagnostics (master §5.6).

A startup check (:func:`assert_no_forbidden_tools`) fails loudly if a future edit
ever lists a forbidden tool in a role.
"""

from __future__ import annotations

from enum import Enum

#: Tools that must never be in any agent allowlist (master §10.1). FastAPI calls
#: weka_upload_dataset itself with a server-controlled path; download/import are
#: not exposed to the model at all.
NEVER_ALLOWED: frozenset[str] = frozenset(
    {"weka_upload_dataset", "weka_download_model", "weka_import_model"}
)


class AgentRole(str, Enum):
    """The role-specialised agents (master §5). Values double as ``agent_role`` in
    telemetry (master §11 event envelope)."""

    TASK_FRAMING = "task_framing"
    EDA_CHECKLIST = "eda_checklist"
    EXPERIMENT_PLANNER = "experiment_planner"
    RESULTS_EXPLAINER = "results_explainer"
    MODEL_CARD = "model_card"
    RECOVERY = "recovery"
    ASSISTANT_CHAT = "assistant_chat"


#: Per-role read/allowed WEKA MCP tools, transcribed from master §5.2–§5.7.
#: Deterministic, non-LLM components (the executor §5.5, calibration §5.8,
#: satisfaction §5.9) are not in this table — they are not tool-calling agents.
ROLE_TOOL_ALLOWLISTS: dict[AgentRole, frozenset[str]] = {
    # §5.2 Task Framing
    AgentRole.TASK_FRAMING: frozenset(
        {"weka_get_dataset", "weka_dataset_summary", "weka_attribute_stats"}
    ),
    # §5.3 EDA Checklist (read-only EDA — fills the interpretive facts of the
    # four-question checklist card shown after upload). Keeps the full read-only
    # EDA set even though the current pre-fetch only needs a couple; harmless and
    # future-proof.
    AgentRole.EDA_CHECKLIST: frozenset(
        {
            "weka_get_dataset",
            "weka_dataset_summary",
            "weka_attribute_stats",
            "weka_histogram",
            "weka_scatter",
            "weka_scatter_matrix",
            "weka_transform_preview",
        }
    ),
    # §5.4 Experiment Planner
    AgentRole.EXPERIMENT_PLANNER: frozenset(
        {
            "weka_list_algorithms",
            "weka_list_filters",
            "weka_filter_metadata",
            "weka_transform_preview",
            "weka_attribute_selection",
        }
    ),
    # §5.6 Results Explainer — normally consumes a ModelReport; only read-only
    # diagnostics where necessary.
    AgentRole.RESULTS_EXPLAINER: frozenset(
        {
            "weka_diag_errors",
            "weka_diag_threshold_curve",
            "weka_diag_pr_curve",
            "weka_diag_calibration",
            "weka_diag_residuals",
        }
    ),
    # Model Card (this feature) — consumes only already-persisted, verified data
    # (ModelReport, CandidateResult rows, ExperimentPlan, DomainSpecification) handed
    # to it as facts in the prompt. Unlike Results Explainer, it never needs a live
    # WEKA call: every diagnostic it grounds on (confusion matrix, class
    # distribution, residual summary) is computed and persisted per-candidate by the
    # executor before the card is ever requested.
    AgentRole.MODEL_CARD: frozenset(),
    # §5.7 Recovery — interprets a structured error; no modification tools.
    AgentRole.RECOVERY: frozenset(),
    # The persistent free-text assistant (the chat composer). Conversational Q&A
    # about the loaded dataset + workflow stage; gets the same read-only EDA set as
    # Dataset Orientation so it can ground answers in verified facts. No training,
    # prediction, or modification tools — purely read-only narration.
    AgentRole.ASSISTANT_CHAT: frozenset(
        {
            "weka_get_dataset",
            "weka_dataset_summary",
            "weka_attribute_stats",
            "weka_histogram",
            "weka_scatter",
            "weka_scatter_matrix",
            "weka_transform_preview",
        }
    ),
}

#: Stages each role is active in (master §5; informational, used by the prompt
#: loader and stage→tool selection tests).
ROLE_STAGES: dict[AgentRole, frozenset[str]] = {
    AgentRole.TASK_FRAMING: frozenset({"upload", "domain", "setup"}),
    AgentRole.EDA_CHECKLIST: frozenset({"upload", "explore"}),
    AgentRole.EXPERIMENT_PLANNER: frozenset({"setup", "run"}),
    AgentRole.RESULTS_EXPLAINER: frozenset({"run", "predict"}),
    # The leaderboard (and its per-candidate model card) only exists on /run.
    AgentRole.MODEL_CARD: frozenset({"run"}),
    AgentRole.RECOVERY: frozenset({"run"}),
    # The chat panel is persistent across the whole workflow, so the assistant is
    # reachable from every stage (and the Explore sub-route).
    AgentRole.ASSISTANT_CHAT: frozenset(
        {"upload", "explore", "domain", "setup", "run", "predict"}
    ),
}


def allowlist_for(role: AgentRole) -> frozenset[str]:
    """The tool allowlist for ``role`` (possibly empty)."""
    return ROLE_TOOL_ALLOWLISTS[role]


def is_allowed(role: AgentRole, tool_name: str) -> bool:
    """True iff ``role`` may call ``tool_name``. Forbidden tools always fail."""
    if tool_name in NEVER_ALLOWED:
        return False
    return tool_name in ROLE_TOOL_ALLOWLISTS[role]


def assert_no_forbidden_tools() -> None:
    """Fail fast if any role lists a NEVER_ALLOWED tool (defensive, run at startup)."""
    for role, tools in ROLE_TOOL_ALLOWLISTS.items():
        overlap = tools & NEVER_ALLOWED
        if overlap:
            raise AssertionError(
                f"role {role.value!r} lists forbidden tool(s) {sorted(overlap)} "
                "— path-exposing tools must never be in an allowlist (master §10.1)"
            )
