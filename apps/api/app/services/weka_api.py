"""Direct client for the WEKA REST API — the dataset upload seam only.

Everything else (metadata, summary, preview) goes through the MCP allowlist
(:mod:`app.services.weka_mcp`). Upload is the exception: ``weka_upload_dataset``
reads a file *path* on the weka-mcp container's disk, and the api and weka-mcp
containers share no volume in compose, so FastAPI cannot hand MCP a local path.
Instead FastAPI POSTs the bytes straight to weka-api's multipart ``/datasets``
(the same call weka-mcp makes internally). This keeps the upload server-controlled
and out of the LLM's reach (master §10.1).

weka-api's ``POST /datasets`` (verified live) takes multipart ``file`` (bytes) +
form ``name`` (stored name, no extension) and returns 201 with::

    {"name", "path", "format", "numInstances", "numAttributes", "classAttribute"}
"""

from __future__ import annotations

import httpx

from app.config import settings

_TIMEOUT = httpx.Timeout(60.0)


class WekaApiError(RuntimeError):
    """A direct WEKA REST API call failed."""

    def __init__(self, message: str, *, status: int | None = None):
        super().__init__(message)
        self.status = status


async def upload_dataset(*, name: str, filename: str, content: bytes) -> dict:
    """Register ``content`` with WEKA under ``name``; return the upload metadata.

    ``filename`` is only used by weka-api to detect ``.csv`` vs ``.arff``; the
    stored handle is ``name`` (our server-controlled namespace).
    """
    files = {"file": (filename, content, "application/octet-stream")}
    data = {"name": name}
    try:
        async with httpx.AsyncClient(timeout=_TIMEOUT) as client:
            resp = await client.post(
                f"{settings.weka_api_url}/datasets", files=files, data=data
            )
    except httpx.HTTPError as exc:  # weka-api unreachable
        raise WekaApiError(f"weka-api unreachable: {exc}") from exc

    if resp.status_code >= 400:
        # weka-api error bodies are {"error": {"code","message"}}; surface the
        # message but never the raw upload contents.
        detail = ""
        try:
            detail = (resp.json().get("error") or {}).get("message", "")
        except Exception:
            detail = resp.text[:200]
        raise WekaApiError(
            f"weka-api upload failed ({resp.status_code}): {detail}",
            status=resp.status_code,
        )

    return resp.json()
