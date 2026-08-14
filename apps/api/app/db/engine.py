"""Async SQLAlchemy engine and session factory.

One module-level engine per process. ``database_url`` is an asyncpg URL
(``postgresql+asyncpg://…``); the same URL is used for migrations (see
app/alembic/env.py), so there is a single source of DB configuration.
"""

from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.config import settings

engine = create_async_engine(
    settings.database_url,
    pool_pre_ping=True,
    future=True,
)

SessionLocal = async_sessionmaker(
    engine,
    expire_on_commit=False,
    class_=AsyncSession,
)
