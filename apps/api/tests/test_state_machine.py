"""Workflow state-machine tests (master §5.1).

Pure unit tests — no DB. Cover the raw transition table, backtracking, and each
forward blocking rule.
"""

from __future__ import annotations

import pytest

from app.workflow.stages import Stage
from app.workflow.state_machine import (
    IllegalTransition,
    WorkflowState,
    allowed_transitions,
    transition_block_reason,
    validate_transition,
)


def _ready_state(current: str) -> WorkflowState:
    """A state where every forward blocking rule passes."""
    return WorkflowState(
        current_stage=current,
        task_type="classification",
        target_column="churned",
        experiment_plan_confirmed=True,
        model_trained=True,
        confidence_recorded=True,
        satisfaction_recorded=True,
    )


# --- Raw transition table -----------------------------------------------------

@pytest.mark.parametrize(
    "current, target",
    [
        (Stage.UPLOAD, Stage.DOMAIN),
        (Stage.DOMAIN, Stage.SETUP),
        (Stage.SETUP, Stage.RUN),
        (Stage.RUN, Stage.PREDICT),
        (Stage.PREDICT, Stage.COMPLETE),
        # backtracking
        (Stage.DOMAIN, Stage.UPLOAD),
        (Stage.SETUP, Stage.DOMAIN),
        (Stage.RUN, Stage.SETUP),
        (Stage.PREDICT, Stage.RUN),
    ],
)
def test_legal_transitions_allowed_when_ready(current: str, target: str) -> None:
    validate_transition(_ready_state(current), target)  # must not raise


@pytest.mark.parametrize(
    "current, target",
    [
        (Stage.UPLOAD, Stage.SETUP),   # skip
        (Stage.UPLOAD, Stage.RUN),     # skip
        (Stage.DOMAIN, Stage.RUN),     # skip
        (Stage.SETUP, Stage.PREDICT),  # skip
        (Stage.UPLOAD, Stage.PREDICT),
        (Stage.COMPLETE, Stage.UPLOAD),  # no transitions from complete
    ],
)
def test_illegal_raw_transitions_rejected(current: str, target: str) -> None:
    with pytest.raises(IllegalTransition):
        validate_transition(_ready_state(current), target)


# --- Backtracking is never blocked by forward rules ---------------------------

def test_backtracking_allowed_even_when_forward_rules_would_fail() -> None:
    bare = WorkflowState(current_stage=Stage.SETUP)  # nothing satisfied
    # forward setup→run is blocked, but setup→domain (back) is fine
    validate_transition(bare, Stage.DOMAIN)
    assert transition_block_reason(bare, Stage.RUN) is not None


# --- Blocking rules -----------------------------------------------------------

def test_domain_to_setup_blocked_without_task_type() -> None:
    s = WorkflowState(current_stage=Stage.DOMAIN, task_type=None)
    assert transition_block_reason(s, Stage.SETUP) is not None


def test_domain_to_setup_blocked_without_target_for_supervised() -> None:
    s = WorkflowState(current_stage=Stage.DOMAIN, task_type="regression", target_column=None)
    assert transition_block_reason(s, Stage.SETUP) is not None


def test_domain_to_setup_allowed_for_clustering_without_target() -> None:
    s = WorkflowState(current_stage=Stage.DOMAIN, task_type="clustering", target_column=None)
    assert transition_block_reason(s, Stage.SETUP) is None


def test_setup_to_run_blocked_without_confirmed_plan() -> None:
    s = WorkflowState(
        current_stage=Stage.SETUP,
        task_type="classification",
        target_column="y",
        experiment_plan_confirmed=False,
    )
    assert transition_block_reason(s, Stage.RUN) is not None


def test_run_to_predict_blocked_without_trained_model() -> None:
    s = WorkflowState(current_stage=Stage.RUN, experiment_plan_confirmed=True, model_trained=False)
    assert transition_block_reason(s, Stage.PREDICT) is not None


def test_predict_to_complete_requires_satisfaction() -> None:
    s = WorkflowState(
        current_stage=Stage.PREDICT,
        model_trained=True,
        satisfaction_recorded=False,
    )
    assert transition_block_reason(s, Stage.COMPLETE) is not None
    s2 = WorkflowState(
        current_stage=Stage.PREDICT,
        model_trained=True,
        satisfaction_recorded=True,
    )
    assert transition_block_reason(s2, Stage.COMPLETE) is None


def test_predict_to_complete_no_longer_requires_confidence() -> None:
    """Confidence is measured outside the app now — the gate only checks satisfaction."""
    s = WorkflowState(
        current_stage=Stage.PREDICT,
        model_trained=True,
        confidence_recorded=False,
        satisfaction_recorded=True,
    )
    assert transition_block_reason(s, Stage.COMPLETE) is None


# --- allowed_transitions reporting --------------------------------------------

def test_allowed_transitions_reports_blocked_with_reasons() -> None:
    s = WorkflowState(current_stage=Stage.DOMAIN, task_type=None)
    result = allowed_transitions(s)
    assert Stage.UPLOAD in result.allowed      # back is allowed
    assert Stage.SETUP in result.blocked        # forward blocked
    assert isinstance(result.blocked[Stage.SETUP], str)
