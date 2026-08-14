"""Session start/resume + workflow-state tests (project-open semantics)."""

from __future__ import annotations

import pytest
from helpers import create_project, sign_up

from app.services.study_service import UPLOAD_WELCOME_TEXT


async def _open(client, project_id: str) -> dict:
    resp = await client.post(f"/api/projects/{project_id}/open")
    assert resp.status_code == 200, resp.text
    return resp.json()


@pytest.mark.asyncio
async def test_create_project_starts_session_at_upload(client) -> None:
    user = await sign_up(client)
    project = await create_project(client)
    opened = await _open(client, project["id"])
    assert opened["currentStage"] == "upload"
    assert opened["participantCode"] == user["id"]
    assert opened["projectId"] == project["id"]


@pytest.mark.asyncio
async def test_reopening_project_resumes(client) -> None:
    await sign_up(client)
    project = await create_project(client)
    first = await _open(client, project["id"])
    second = await _open(client, project["id"])
    assert second["id"] == first["id"]
    assert second["resumed"] is True


@pytest.mark.asyncio
async def test_create_project_seeds_upload_welcome(client) -> None:
    """A freshly created session has exactly one seeded assistant welcome turn that
    GET /api/chat-messages returns first."""
    await sign_up(client)
    project = await create_project(client)
    started = await _open(client, project["id"])
    msgs = (
        await client.get(
            "/api/chat-messages", params={"studySessionId": started["id"]}
        )
    ).json()["messages"]

    welcomes = [m for m in msgs if m["content"] == UPLOAD_WELCOME_TEXT]
    assert len(welcomes) == 1
    welcome = welcomes[0]
    assert welcome["role"] == "assistant"
    assert welcome["stage"] == "upload"
    # Seeded before any other turn, so it is the first message in the transcript.
    assert msgs[0]["content"] == UPLOAD_WELCOME_TEXT


@pytest.mark.asyncio
async def test_resume_does_not_duplicate_welcome(client) -> None:
    """Resuming an active session must not seed a second welcome."""
    await sign_up(client)
    project = await create_project(client)
    first = await _open(client, project["id"])
    await _open(client, project["id"])  # resume
    msgs = (
        await client.get(
            "/api/chat-messages", params={"studySessionId": first["id"]}
        )
    ).json()["messages"]
    welcomes = [m for m in msgs if m["content"] == UPLOAD_WELCOME_TEXT]
    assert len(welcomes) == 1


@pytest.mark.asyncio
async def test_get_returns_current_stage(client) -> None:
    await sign_up(client)
    project = await create_project(client)
    started = await _open(client, project["id"])
    fetched = (await client.get(f"/api/study-sessions/{started['id']}")).json()
    assert fetched["currentStage"] == started["currentStage"]


@pytest.mark.asyncio
async def test_session_endpoints_require_auth(client) -> None:
    resp = await client.get("/api/study-sessions/session_whatever")
    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_workflow_endpoint_reports_allowed_and_blocked(client) -> None:
    await sign_up(client)
    project = await create_project(client)
    started = await _open(client, project["id"])
    wf = (await client.get(f"/api/study-sessions/{started['id']}/workflow")).json()
    assert wf["currentStage"] == "upload"
    # From upload, only domain is reachable, and it is not blocked at the upload
    # stage (the task_type rule applies to domain->setup).
    assert wf["allowedTransitions"] == ["domain"]
    # A fresh session has no artefacts to rehydrate from.
    assert wf["datasetId"] is None
    assert wf["experimentPlanId"] is None
    assert wf["modelRunId"] is None
