"""Local-first storage backend — wraps `STORAGE_DIR` exactly as it was
implicitly intended before this module existed. Used in dev/compose and CI;
never used when `STORAGE_BACKEND=azure_blob` (see app/storage/__init__.py).
"""

from __future__ import annotations

import asyncio
from pathlib import Path


class LocalDiskBackend:
    def __init__(self, root: str):
        self._root = Path(root)

    def _path(self, container: str, key: str) -> Path:
        return self._root / container / key

    async def save(self, container: str, key: str, data: bytes) -> str:
        path = self._path(container, key)
        await asyncio.to_thread(self._write, path, data)
        return path.as_uri()

    def _write(self, path: Path, data: bytes) -> None:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)

    async def load(self, container: str, key: str) -> bytes:
        path = self._path(container, key)
        return await asyncio.to_thread(path.read_bytes)
