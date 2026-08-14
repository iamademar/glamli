"""Project endpoint tests: create/list/open, session lifecycle, user scoping."""

from __future__ import annotations

import pytest

from app.config import settings
from app.services.study_service import UPLOAD_WELCOME_TEXT


async def _sign_up(client, email: str | None = None) -> dict:
    """Start an anonymous participant session. Each call mints a new one, so
    ``email`` is accepted and ignored (kept so call sites still read as
    "a different user")."""
    resp = await client.post("/api/auth/anonymous", json={})
    assert resp.status_code == 201
    return resp.json()


async def _create_project(client, name: str = "Churn model") -> dict:
    resp = await client.post("/api/projects", json={"name": name})
    assert resp.status_code == 201
    return resp.json()


@pytest.mark.asyncio
async def test_create_project_seeds_session_and_welcome(client) -> None:
    await _sign_up(client)
    project = await _create_project(client)
    assert project["name"] == "Churn model"

    opened = (await client.post(f"/api/projects/{project['id']}/open")).json()
    assert opened["projectId"] == project["id"]
    assert opened["currentStage"] == "upload"
    assert opened["resumed"] is True  # create already made the session

    msgs = (
        await client.get("/api/chat-messages", params={"studySessionId": opened["id"]})
    ).json()["messages"]
    welcomes = [m for m in msgs if m["content"] == UPLOAD_WELCOME_TEXT]
    assert len(welcomes) == 1


@pytest.mark.asyncio
async def test_open_resumes_single_active_session(client) -> None:
    await _sign_up(client)
    project = await _create_project(client)
    first = (await client.post(f"/api/projects/{project['id']}/open")).json()
    second = (await client.post(f"/api/projects/{project['id']}/open")).json()
    assert second["id"] == first["id"]
    assert second["resumed"] is True


@pytest.mark.asyncio
async def test_open_after_complete_starts_fresh_session(client) -> None:
    await _sign_up(client)
    project = await _create_project(client)
    first = (await client.post(f"/api/projects/{project['id']}/open")).json()

    done = await client.post(f"/api/study-sessions/{first['id']}/complete")
    assert done.status_code == 200

    reopened = (await client.post(f"/api/projects/{project['id']}/open")).json()
    assert reopened["id"] != first["id"]
    assert reopened["resumed"] is False
    assert reopened["currentStage"] == "upload"


@pytest.mark.asyncio
async def test_list_shows_own_projects_with_stage(client) -> None:
    await _sign_up(client)
    project = await _create_project(client, name="First")
    await _create_project(client, name="Second")

    listed = (await client.get("/api/projects")).json()["projects"]
    assert [p["name"] for p in listed] == ["Second", "First"]
    by_id = {p["id"]: p for p in listed}
    assert by_id[project["id"]]["currentStage"] == "upload"
    assert by_id[project["id"]]["sessionStatus"] == "active"


@pytest.mark.asyncio
async def test_projects_are_scoped_per_user(client) -> None:
    await _sign_up(client, email="a@example.com")
    project_a = await _create_project(client, name="A's project")

    client.cookies.clear()
    await _sign_up(client, email="b@example.com")

    listed = (await client.get("/api/projects")).json()["projects"]
    assert listed == []
    assert (await client.get(f"/api/projects/{project_a['id']}")).status_code == 404
    assert (await client.post(f"/api/projects/{project_a['id']}/open")).status_code == 404


@pytest.mark.asyncio
async def test_projects_require_auth(client) -> None:
    assert (await client.post("/api/projects", json={"name": "X"})).status_code == 401
    assert (await client.get("/api/projects")).status_code == 401


@pytest.mark.asyncio
async def test_create_project_rejects_empty_name(client) -> None:
    await _sign_up(client)
    resp = await client.post("/api/projects", json={"name": ""})
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_two_users_can_each_have_active_projects(client) -> None:
    """The one-active-session rule is per project, not per user."""
    await _sign_up(client)
    p1 = await _create_project(client, name="One")
    p2 = await _create_project(client, name="Two")
    s1 = (await client.post(f"/api/projects/{p1['id']}/open")).json()
    s2 = (await client.post(f"/api/projects/{p2['id']}/open")).json()
    assert s1["id"] != s2["id"]
    assert settings.session_cookie_name in client.cookies
