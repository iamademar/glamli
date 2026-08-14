"""LocalDiskBackend (app/storage/) — the dev/compose/CI default (plan 12 §3.5)."""

from __future__ import annotations

import pytest

from app.storage.local_disk import LocalDiskBackend


@pytest.mark.asyncio
async def test_save_then_load_round_trips(tmp_path) -> None:
    backend = LocalDiskBackend(root=str(tmp_path))

    uri = await backend.save("reports", "report_001.json", b'{"ok": true}')

    assert uri.startswith("file://")
    assert await backend.load("reports", "report_001.json") == b'{"ok": true}'


@pytest.mark.asyncio
async def test_save_creates_container_subdirectory(tmp_path) -> None:
    backend = LocalDiskBackend(root=str(tmp_path))

    await backend.save("exports", "export_001.csv", b"a,b,c")

    assert (tmp_path / "exports" / "export_001.csv").read_bytes() == b"a,b,c"
