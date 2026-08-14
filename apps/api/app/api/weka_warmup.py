"""Fire-and-forget warm-up ping for weka-api and weka-mcp (plan 12 §3.2).

Both services scale to zero in Azure (Container Apps `minReplicas: 0` — see
infrastructure/modules/container-app-weka-api.bicep and
container-app-weka-mcp.bicep) to avoid paying for idle JVM/Node uptime all
month. That means the first real WEKA call of a study session can hit a cold
container. Rather than keeping them warm 24/7, the frontend calls this route
the moment the Upload stage mounts (before file-select) so a cold start has a
head start on the participant's first upload.

Both services are internal-ingress-only in Azure, so the browser cannot ping
their `/health`/`/healthz` routes directly — this route exists purely to proxy
that ping through FastAPI, which *can* reach them on the internal network.

Best-effort by design: this endpoint always returns 202 regardless of whether
either downstream ping actually succeeded. A cold or briefly-unreachable
weka-api/weka-mcp is expected and not an error condition worth surfacing to
the caller; the point is only to have *fired* the wake-up signal.
"""

from __future__ import annotations

import asyncio
import logging

import httpx
from fastapi import APIRouter, status

from app.config import settings

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/api/weka", tags=["weka"])

_PING_TIMEOUT = httpx.Timeout(5.0, connect=3.0)


async def _ping(name: str, url: str) -> None:
    try:
        async with httpx.AsyncClient(timeout=_PING_TIMEOUT) as client:
            await client.get(url)
    except httpx.HTTPError as exc:  # cold start / transient unreachability — expected
        logger.info("weka warm-up ping to %s (%s) did not complete: %s", name, url, exc)


@router.post("/warmup", status_code=status.HTTP_202_ACCEPTED)
async def warmup() -> dict:
    """Kick off best-effort warm-up pings to weka-api and weka-mcp; don't wait."""
    asyncio.create_task(_ping("weka-api", f"{settings.weka_api_url}/health"))
    asyncio.create_task(
        _ping("weka-mcp", f"{settings.weka_mcp_url.removesuffix('/mcp')}/healthz")
    )
    return {"status": "accepted"}
