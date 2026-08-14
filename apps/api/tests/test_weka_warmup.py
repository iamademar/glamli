"""Weka warm-up proxy endpoint (plan 12 §3.2) — always accepts, never blocks."""

from __future__ import annotations

import pytest


@pytest.mark.asyncio
async def test_warmup_accepted_even_with_weka_unreachable(client) -> None:
    """No local weka-api/weka-mcp is running in the test environment — the
    endpoint must still return 202 rather than propagating a connection error."""
    resp = await client.post("/api/weka/warmup")
    assert resp.status_code == 202
    assert resp.json()["status"] == "accepted"
