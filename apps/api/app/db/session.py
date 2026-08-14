"""FastAPI dependency that yields one async DB session per request.

Endpoints/services commit explicitly (``await session.commit()``) so transaction
boundaries are clear — this matters for the idempotent event-batch insert, which
relies on a single transaction reaching the unique-constraint conflict.
"""

from __future__ import annotations

from collections.abc import AsyncIterator

from sqlalchemy.ext.asyncio import AsyncSession

from app.db.engine import SessionLocal


async def get_session() -> AsyncIterator[AsyncSession]:
    async with SessionLocal() as session:
        yield session
