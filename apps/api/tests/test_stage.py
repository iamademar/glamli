"""Tests for the PATCH /api/study-sessions/{id}/stage endpoint and the
edge-only validation flag on the state machine."""

from __future__ import annotations

import pytest
from helpers import create_project, sign_up, start_project_session

from app.workflow.stages import Stage
from app.workflow.state_machine import (
    IllegalTransition,
    WorkflowState,
    validate_transition,
)

# --- state machine: enforce_gates flag ----------------------------------------

def test_edge_only_allows_forward_without_artefacts() -> None:
    # domain->setup normally needs a task_type, but edge-only validation skips it.
    bare = WorkflowState(current_stage=Stage.DOMAIN)
    validate_transition(bare, Stage.SETUP, enforce_gates=False)  # must not raise


def test_edge_only_still_rejects_a_skip() -> None:
    bare = WorkflowState(current_stage=Stage.UPLOAD)
    with pytest.raises(IllegalTransition):
        validate_transition(bare, Stage.RUN, enforce_gates=False)  # upload->run is not an edge


def test_edge_only_allows_backward() -> None:
    bare = WorkflowState(current_stage=Stage.SETUP)
    validate_transition(bare, Stage.DOMAIN, enforce_gates=False)  # must not raise


def test_gated_validation_still_blocks_forward_without_artefacts() -> None:
    bare = WorkflowState(current_stage=Stage.DOMAIN)
    with pytest.raises(IllegalTransition):
        validate_transition(bare, Stage.SETUP, enforce_gates=True)


# --- API endpoint -------------------------------------------------------------

async def _start(client) -> str:
    return await start_project_session(client)


@pytest.mark.asyncio
async def test_patch_stage_advances_forward(client) -> None:
    sid = await _start(client)
    resp = await client.patch(f"/api/study-sessions/{sid}/stage", json={"stage": "domain"})
    assert resp.status_code == 200
    assert resp.json()["currentStage"] == "domain"


@pytest.mark.asyncio
async def test_patch_stage_advances_through_to_predict(client) -> None:
    sid = await _start(client)
    for stage in ["domain", "setup", "run", "predict"]:
        resp = await client.patch(f"/api/study-sessions/{sid}/stage", json={"stage": stage})
        assert resp.status_code == 200, resp.text
        assert resp.json()["currentStage"] == stage


@pytest.mark.asyncio
async def test_patch_stage_allows_backward(client) -> None:
    sid = await _start(client)
    await client.patch(f"/api/study-sessions/{sid}/stage", json={"stage": "domain"})
    await client.patch(f"/api/study-sessions/{sid}/stage", json={"stage": "setup"})
    resp = await client.patch(f"/api/study-sessions/{sid}/stage", json={"stage": "domain"})
    assert resp.status_code == 200
    assert resp.json()["currentStage"] == "domain"


@pytest.mark.asyncio
async def test_patch_stage_rejects_a_skip(client) -> None:
    sid = await _start(client)
    resp = await client.patch(f"/api/study-sessions/{sid}/stage", json={"stage": "run"})
    assert resp.status_code == 409


@pytest.mark.asyncio
async def test_patch_stage_unknown_session_404(client) -> None:
    await sign_up(client)  # signed in — a bogus id must 404, not 401
    resp = await client.patch("/api/study-sessions/session_nope/stage", json={"stage": "domain"})
    assert resp.status_code == 404


@pytest.mark.asyncio
async def test_patch_stage_persists_for_resume(client) -> None:
    """After advancing, GET returns the new stage (so a resume restores progress)."""
    await sign_up(client)
    project = await create_project(client)
    sid = (await client.post(f"/api/projects/{project['id']}/open")).json()["id"]
    await client.patch(f"/api/study-sessions/{sid}/stage", json={"stage": "domain"})
    await client.patch(f"/api/study-sessions/{sid}/stage", json={"stage": "setup"})
    fetched = (await client.get(f"/api/study-sessions/{sid}")).json()
    assert fetched["currentStage"] == "setup"
    # Re-opening the same project resumes the session at its current stage.
    resumed = (await client.post(f"/api/projects/{project['id']}/open")).json()
    assert resumed["resumed"] is True
    assert resumed["currentStage"] == "setup"
