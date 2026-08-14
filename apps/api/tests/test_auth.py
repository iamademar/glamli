"""Auth endpoint tests: anonymous session start, me, logout, session expiry.

There is no account path — see ``test_account_endpoints_do_not_exist`` and
``test_no_account_routes_registered`` at the bottom, which assert that sign-up
and login are absent by construction rather than disabled by a flag.
"""

from __future__ import annotations

from datetime import timedelta

import pytest
from sqlalchemy import select, update

from app.config import settings
from app.core.time import utc_now
from app.models.participant import Participant
from app.models.user import AuthSession


async def _start(client, **body):
    """Start an anonymous participant session (the app's only entry point)."""
    return await client.post("/api/auth/anonymous", json=body)


# --- Anonymous session start -----------------------------------------------


@pytest.mark.asyncio
async def test_anonymous_start_creates_identityless_session(client, db_session) -> None:
    resp = await _start(client, mlExpertise="intermediate")
    assert resp.status_code == 201
    body = resp.json()
    # No PII: email/name are null, and the chosen expertise is kept.
    assert body["email"] is None
    assert body["name"] is None
    assert body["mlExpertise"] == "intermediate"

    set_cookie = resp.headers["set-cookie"].lower()
    assert settings.session_cookie_name in set_cookie and "httponly" in set_cookie

    # Cookie signs the participant in.
    me = await client.get("/api/auth/me")
    assert me.status_code == 200 and me.json()["id"] == body["id"]

    # The participant_code FK chain is anchored on the user id.
    participant = await db_session.scalar(
        select(Participant).where(Participant.participant_code == body["id"])
    )
    assert participant is not None


@pytest.mark.asyncio
async def test_anonymous_start_defaults_ml_expertise(client) -> None:
    resp = await _start(client)
    assert resp.status_code == 201
    assert resp.json()["mlExpertise"] == "beginner"


@pytest.mark.asyncio
async def test_anonymous_start_rejects_invalid_ml_expertise(client) -> None:
    assert (await _start(client, mlExpertise="wizard")).status_code == 422


@pytest.mark.asyncio
async def test_anonymous_start_persists_experience_note(client) -> None:
    resp = await _start(
        client, mlExpertise="beginner", mlExperienceNote="  two stats courses  "
    )
    assert resp.status_code == 201
    # Trimmed on the way in and echoed back.
    assert resp.json()["mlExperienceNote"] == "two stats courses"
    assert (await client.get("/api/auth/me")).json()["mlExperienceNote"] == (
        "two stats courses"
    )


@pytest.mark.asyncio
async def test_anonymous_start_blank_experience_note_is_null(client) -> None:
    resp = await _start(client, mlExpertise="beginner", mlExperienceNote="   ")
    assert resp.status_code == 201
    assert resp.json()["mlExperienceNote"] is None


@pytest.mark.asyncio
async def test_anonymous_start_rejects_overlong_experience_note(client) -> None:
    resp = await _start(client, mlExpertise="beginner", mlExperienceNote="x" * 501)
    assert resp.status_code == 422


@pytest.mark.asyncio
async def test_each_start_mints_a_distinct_participant(client) -> None:
    """Every call creates a new participant — there is no way to sign back in to
    an existing one. The test helpers rely on this to get a second user."""
    first = (await _start(client)).json()["id"]
    client.cookies.clear()
    second = (await _start(client)).json()["id"]
    assert first != second


# --- Profile (PATCH /me) ----------------------------------------------------


@pytest.mark.asyncio
async def test_update_me_changes_ml_expertise(client) -> None:
    await _start(client)
    resp = await client.patch("/api/auth/me", json={"mlExpertise": "intermediate"})
    assert resp.status_code == 200
    assert resp.json()["mlExpertise"] == "intermediate"
    assert (await client.get("/api/auth/me")).json()["mlExpertise"] == "intermediate"


@pytest.mark.asyncio
async def test_update_me_requires_cookie(client) -> None:
    resp = await client.patch("/api/auth/me", json={"mlExpertise": "advanced"})
    assert resp.status_code == 401


# --- Cookie sessions --------------------------------------------------------


@pytest.mark.asyncio
async def test_me_requires_cookie(client) -> None:
    resp = await client.get("/api/auth/me")
    assert resp.status_code == 401


@pytest.mark.asyncio
async def test_me_rejects_garbage_cookie(client) -> None:
    client.cookies.set(settings.session_cookie_name, "not-a-real-token")
    assert (await client.get("/api/auth/me")).status_code == 401


@pytest.mark.asyncio
async def test_logout_revokes_server_side(client) -> None:
    """A logged-out token stays dead even if the client re-presents the cookie."""
    await _start(client)
    raw_token = client.cookies.get(settings.session_cookie_name)
    assert raw_token

    resp = await client.post("/api/auth/logout")
    assert resp.status_code == 204

    client.cookies.set(settings.session_cookie_name, raw_token)
    assert (await client.get("/api/auth/me")).status_code == 401

    # Idempotent: logging out again (even with the dead cookie) is fine.
    assert (await client.post("/api/auth/logout")).status_code == 204


@pytest.mark.asyncio
async def test_expired_session_rejected(client, db_session) -> None:
    await _start(client)
    await db_session.execute(update(AuthSession).values(expires_at=utc_now() - timedelta(seconds=1)))
    await db_session.commit()
    assert (await client.get("/api/auth/me")).status_code == 401


# --- No account path, by construction ---------------------------------------


@pytest.mark.asyncio
@pytest.mark.parametrize("path", ["/api/auth/sign-up", "/api/auth/login"])
async def test_account_endpoints_do_not_exist(client, path) -> None:
    assert (await client.post(path, json={})).status_code == 404


@pytest.mark.asyncio
async def test_client_config_endpoint_is_gone(client) -> None:
    """It existed only to ship the study_mode flag to the frontend."""
    assert (await client.get("/api/config")).status_code == 404


def test_no_account_routes_registered() -> None:
    """The 404s above must come from absent routes, not a runtime flag — and no
    flag may reintroduce them. This fails if anyone re-adds either."""
    from app.main import app

    paths = {getattr(route, "path", None) for route in app.routes}
    assert "/api/auth/sign-up" not in paths
    assert "/api/auth/login" not in paths
    assert "/api/config" not in paths
    assert not hasattr(settings, "study_mode")
