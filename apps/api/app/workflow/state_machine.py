"""Deterministic workflow state machine (master §5.1).

Pure functions over a small ``WorkflowState`` dataclass — no ORM, no LLM — so the
transition policy and blocking rules are fully unit-testable in isolation. The
backend enforces transitions server-side; stage-advancing endpoints call
``validate_transition`` and reject illegal moves with HTTP 409.

Blocking rules read flags for artefacts that arrive in later slices (experiment
plan in slice 08, trained model in slice 09); those flags default False here and
become real once their tables exist.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from app.workflow.stages import Stage

#: Allowed raw transitions (master §5.1). Reaching a target still requires its
#: blocking rule to pass (see BLOCKING_RULES).
ALLOWED_TRANSITIONS: dict[str, set[str]] = {
    Stage.UPLOAD: {Stage.DOMAIN},
    Stage.DOMAIN: {Stage.UPLOAD, Stage.SETUP},
    Stage.SETUP: {Stage.DOMAIN, Stage.RUN},
    Stage.RUN: {Stage.SETUP, Stage.PREDICT},
    Stage.PREDICT: {Stage.RUN, Stage.COMPLETE},
}


@dataclass(frozen=True)
class WorkflowState:
    """The minimal facts the state machine needs to decide transitions."""

    current_stage: str
    task_type: str | None = None
    target_column: str | None = None
    experiment_plan_confirmed: bool = False
    model_trained: bool = False
    confidence_recorded: bool = False
    satisfaction_recorded: bool = False


def _requires_target(task_type: str | None) -> bool:
    # Classification and regression require a target; clustering does not.
    return task_type in {"classification", "regression"}


# Each rule maps a target stage to a predicate returning a blocking reason string
# (or None if not blocked). Forward progression is gated; going back is always
# allowed (handled in allowed_transitions by only applying rules to "forward"
# targets).
def _block_setup(s: WorkflowState) -> str | None:
    if s.task_type is None:
        return "A task type must be selected before continuing to Setup."
    if _requires_target(s.task_type) and not s.target_column:
        return "A target column must be selected for classification or regression."
    return None


def _block_run(s: WorkflowState) -> str | None:
    if not s.experiment_plan_confirmed:
        return "A validated experiment plan must be confirmed before the Run stage."
    return None


def _block_predict(s: WorkflowState) -> str | None:
    if not s.model_trained:
        return "A model must be trained successfully before the Predict stage."
    return None


def _block_complete(s: WorkflowState) -> str | None:
    if not s.satisfaction_recorded:
        return "Satisfaction responses are required before the task can be completed."
    return None


BLOCKING_RULES: dict[str, Callable[[WorkflowState], str | None]] = {
    Stage.SETUP: _block_setup,
    Stage.RUN: _block_run,
    Stage.PREDICT: _block_predict,
    Stage.COMPLETE: _block_complete,
}

#: Forward order, so we only apply blocking rules to forward moves (backtracking
#: is always permitted by the rail; master §5.1 lists e.g. domain→upload).
_STAGE_ORDER = [Stage.UPLOAD, Stage.DOMAIN, Stage.SETUP, Stage.RUN, Stage.PREDICT, Stage.COMPLETE]
_STAGE_INDEX: dict[str, int] = {str(stage): i for i, stage in enumerate(_STAGE_ORDER)}


def _is_forward(current: str, target: str) -> bool:
    return _STAGE_INDEX.get(target, -1) > _STAGE_INDEX.get(current, -1)


def transition_block_reason(
    state: WorkflowState, target: str, *, enforce_gates: bool = True
) -> str | None:
    """Return the reason ``target`` is blocked from ``state``, or None if allowed.

    Returns a reason string for: an unknown current stage, a raw transition that
    is not permitted, or (when ``enforce_gates``) a forward transition whose
    artefact-blocking rule fails. With ``enforce_gates=False`` only the edge is
    validated (legal single-step move), not the artefact gating — useful while the
    artefact flags those gates depend on are not yet populated (slices 07-09).
    """
    current = state.current_stage
    if current not in ALLOWED_TRANSITIONS:
        return f"No transitions are defined from stage {current!r}."
    if target not in ALLOWED_TRANSITIONS[current]:
        return f"Cannot move from {current!r} to {target!r}."
    if enforce_gates and _is_forward(current, target):
        rule = BLOCKING_RULES.get(target)
        if rule is not None:
            return rule(state)
    return None


@dataclass(frozen=True)
class TransitionOptions:
    """What the frontend rail needs to lock correctly."""

    allowed: list[str]
    blocked: dict[str, str]


def allowed_transitions(state: WorkflowState) -> TransitionOptions:
    """Compute the allowed and blocked transitions from ``state``."""
    current = state.current_stage
    allowed: list[str] = []
    blocked: dict[str, str] = {}
    for target in sorted(ALLOWED_TRANSITIONS.get(current, set())):
        reason = transition_block_reason(state, target)
        if reason is None:
            allowed.append(target)
        else:
            blocked[target] = reason
    return TransitionOptions(allowed=allowed, blocked=blocked)


class IllegalTransition(Exception):
    """Raised when a requested stage transition is not permitted."""

    def __init__(self, reason: str) -> None:
        super().__init__(reason)
        self.reason = reason


def validate_transition(
    state: WorkflowState, target: str, *, enforce_gates: bool = True
) -> None:
    """Raise IllegalTransition if moving to ``target`` is not allowed.

    ``enforce_gates=False`` validates only the edge (legal single-step move),
    skipping artefact gating — see ``transition_block_reason``.
    """
    reason = transition_block_reason(state, target, enforce_gates=enforce_gates)
    if reason is not None:
        raise IllegalTransition(reason)
