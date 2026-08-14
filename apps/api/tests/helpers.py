"""Shared test helpers for the authenticated project/session flow.

There are no accounts: ``sign_up`` starts an *anonymous participant* session
(``POST /api/auth/anonymous``), which is the app's only entry point.

``start_project_session`` signs the client in (once — the httpx cookie jar
persists the session cookie), creates a project, and opens it, returning the
active study-session id.
"""

from __future__ import annotations

from httpx import AsyncClient


async def sign_up(
    client: AsyncClient,
    *,
    email: str | None = None,
    name: str | None = None,
    password: str | None = None,
) -> dict:
    """Start a fresh anonymous participant session (sets the cookie).

    Every call mints a *new* participant, so callers wanting a second distinct
    user just call it again (clearing the cookie jar first if they need the
    original session to stay usable). ``email``/``name``/``password`` are
    accepted and ignored: anonymous participants carry no identity, and keeping
    the kwargs lets the existing call sites read unchanged.
    """
    resp = await client.post("/api/auth/anonymous", json={})
    assert resp.status_code == 201, resp.text
    return resp.json()


async def create_project(client: AsyncClient, *, name: str = "Test project") -> dict:
    resp = await client.post("/api/projects", json={"name": name})
    assert resp.status_code == 201, resp.text
    return resp.json()


async def start_project_session(client: AsyncClient, *, name: str = "Test project") -> str:
    """Sign in (if needed), create a project, open it → active session id.

    Repeated calls on the same client reuse the signed-in user but create a NEW
    project each time (i.e. independent sessions). Resume semantics are exercised
    by re-opening the same project (see test_session_resume.py)."""
    me = await client.get("/api/auth/me")
    if me.status_code == 401:
        await sign_up(client)
    project = await create_project(client, name=name)
    opened = await client.post(f"/api/projects/{project['id']}/open")
    assert opened.status_code == 200, opened.text
    return opened.json()["id"]
