"""The storage backend protocol every implementation satisfies.

`container` names one of the three first-class buckets the Azure architecture
lists (master §15): "datasets", "reports", "exports". `LocalDiskBackend` maps
each to a subdirectory under `storage_dir`; `AzureBlobBackend` maps each to a
same-named Blob container (see infrastructure/modules/storage.bicep).
"""

from __future__ import annotations

from typing import Protocol


class StorageBackend(Protocol):
    async def save(self, container: str, key: str, data: bytes) -> str:
        """Persist `data` under `key` within `container`; return a backend-specific URI."""
        ...

    async def load(self, container: str, key: str) -> bytes:
        """Read back the bytes previously saved under `key` within `container`."""
        ...
