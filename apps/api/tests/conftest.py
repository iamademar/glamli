"""Async test fixtures: a test database, per-test cleanup, and an httpx client
bound to the app with the DB dependency overridden.

The test DB URL comes from TEST_DATABASE_URL (default: the DEDICATED ``glamli_test``
database on the compose Postgres on host port 5433 — NOT the ``glamli`` dev database).
The session setup does a drop_all/create_all, so pointing this at the dev database would
destroy dev data; ``glamli_test`` keeps tests isolated from anything you're working on.
Create it once with::

    docker exec glamli-postgres psql -U glamli -d postgres -c "CREATE DATABASE glamli_test"

Schema is created once per session. Because services commit explicitly (the idempotent
event insert relies on real commits reaching the unique constraint), we isolate tests by
TRUNCATEing all tables before each test rather than wrapping each in a rollback.

asyncpg connections are bound to the event loop that created them, so the engine
is created fresh inside each test's loop (function-scoped) to avoid cross-loop
errors under pytest-asyncio. Schema creation is a one-time session setup done on
its own short-lived engine.
"""

from __future__ import annotations

import asyncio
import os
from collections.abc import AsyncIterator

import pytest
import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

TEST_DATABASE_URL = os.environ.get(
    "TEST_DATABASE_URL",
    "postgresql+asyncpg://glamli:glamli_dev@127.0.0.1:5433/glamli_test",
)


def _create_schema_once() -> None:
    """Drop+create all tables once per test session, on a throwaway loop/engine."""
    from app.models import Base

    async def _run() -> None:
        engine = create_async_engine(TEST_DATABASE_URL)
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.drop_all)
            await conn.run_sync(Base.metadata.create_all)
        await engine.dispose()

    asyncio.run(_run())


@pytest.fixture(scope="session", autouse=True)
def _schema() -> None:
    _create_schema_once()


@pytest_asyncio.fixture
async def engine() -> AsyncIterator:
    """A fresh engine bound to the current test's event loop."""
    eng = create_async_engine(TEST_DATABASE_URL)
    yield eng
    await eng.dispose()


@pytest_asyncio.fixture
async def session_factory(engine) -> AsyncIterator[async_sessionmaker]:
    # Truncate before each test for isolation.
    from app.models import Base

    tables = ", ".join(t.name for t in reversed(Base.metadata.sorted_tables))
    async with engine.begin() as conn:
        await conn.execute(text(f"TRUNCATE {tables} RESTART IDENTITY CASCADE"))
    yield async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)


@pytest_asyncio.fixture
async def db_session(session_factory) -> AsyncIterator[AsyncSession]:
    async with session_factory() as session:
        yield session


@pytest_asyncio.fixture
async def client(session_factory) -> AsyncIterator[AsyncClient]:
    """An httpx client bound to the FastAPI app. Each request gets its own session
    from the test factory, mirroring production (one session per request)."""
    from app.db.session import get_session
    from app.main import app

    async def _override_get_session() -> AsyncIterator[AsyncSession]:
        async with session_factory() as session:
            yield session

    app.dependency_overrides[get_session] = _override_get_session
    transport = ASGITransport(app=app)
    async with AsyncClient(transport=transport, base_url="http://test") as ac:
        yield ac
    app.dependency_overrides.clear()
