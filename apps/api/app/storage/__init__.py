"""Storage backend abstraction (plan 12 §3.5, master §9).

`STORAGE_DIR`/`storage_dir` was declared in app/config.py from the start but
never wired to any file I/O — datasets flow directly through weka-api's own
disk today, and this module exists for whatever code (reports, research
exports) needs to persist bytes outside of weka-api's storage. Local dev/
compose keeps using plain disk (`LocalDiskBackend`); Azure deployment swaps in
`AzureBlobBackend` via the `storage_backend` setting, the same toggle pattern
already used for Azure OpenAI vs. the local OpenAI-compatible stand-in.
"""

from __future__ import annotations

from app.config import settings

from .azure_blob import AzureBlobBackend
from .backend import StorageBackend
from .local_disk import LocalDiskBackend

__all__ = ["StorageBackend", "AzureBlobBackend", "LocalDiskBackend", "get_storage_backend"]

_backend: StorageBackend | None = None


def get_storage_backend() -> StorageBackend:
    """Return the process-wide storage backend, chosen by `settings.storage_backend`."""
    global _backend
    if _backend is None:
        if settings.storage_backend == "azure_blob":
            if not settings.azure_storage_account_url:
                raise RuntimeError(
                    "STORAGE_BACKEND=azure_blob requires AZURE_STORAGE_ACCOUNT_URL to be set"
                )
            _backend = AzureBlobBackend(account_url=settings.azure_storage_account_url)
        else:
            _backend = LocalDiskBackend(root=settings.storage_dir)
    return _backend
