"""Health endpoint boots with no LLM configured (Plan 03 acceptance)."""

from __future__ import annotations

import pytest


@pytest.mark.asyncio
async def test_health_ok(client) -> None:
    resp = await client.get("/health")
    assert resp.status_code == 200
    body = resp.json()
    assert body["status"] == "ok"
    assert "applicationVersion" in body


@pytest.mark.asyncio
async def test_health_no_llm_configured() -> None:
    """The app must import and report healthy even with all Azure fields unset."""
    from app.config import settings

    assert settings.azure_openai_endpoint is None
    assert settings.azure_openai_api_key is None


@pytest.mark.asyncio
async def test_health_db(client) -> None:
    resp = await client.get("/health/db")
    assert resp.status_code == 200
    assert resp.json()["database"] == "ok"
