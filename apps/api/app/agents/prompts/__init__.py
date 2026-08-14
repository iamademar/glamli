"""Versioned, frozen role prompts (plan 04 §4, master §19).

Each role's system prompt lives in a Markdown file at
``app/agents/prompts/<role>/<version>.md``. The file *is* the source of truth and
is pinned by git for reproducibility (master §19); the active version is recorded
in ``prompt_versions`` and the run manifest. There is deliberately no database
copy of the prompt text — the frozen study build is the commit.

:func:`load_prompt` reads and caches a role's prompt for a version;
:func:`register_prompt_version` records the version string in ``prompt_versions``
idempotently so a session can be tied back to the exact prompt set in effect.

A role here is the :class:`app.agents.roles.AgentRole` value (``data_analyst`` …);
the two research components (expertise, satisfaction) keep their prompts under
``expertise/`` and ``satisfaction/`` and use their own settings-pinned versions.
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.versions import PromptVersion

_PROMPTS_DIR = Path(__file__).resolve().parent


class PromptNotFound(FileNotFoundError):
    """No prompt file exists for the requested role + version."""


@lru_cache(maxsize=64)
def load_prompt(role: str, version: str) -> str:
    """Return the system prompt text for ``role`` at ``version``.

    ``role`` is a directory name under ``prompts/`` (an ``AgentRole`` value, or
    ``"expertise"`` / ``"satisfaction"`` for the research components). Raises
    :class:`PromptNotFound` if the file is missing — a frozen build must never
    silently fall back to a different prompt.
    """
    path = _PROMPTS_DIR / role / f"{version}.md"
    if not path.is_file():
        raise PromptNotFound(
            f"no prompt for role={role!r} version={version!r} (looked at {path})"
        )
    return path.read_text(encoding="utf-8").strip()


def available_versions(role: str) -> list[str]:
    """List the prompt versions on disk for ``role`` (sorted)."""
    role_dir = _PROMPTS_DIR / role
    if not role_dir.is_dir():
        return []
    return sorted(p.stem for p in role_dir.glob("*.md"))


async def register_prompt_version(session: AsyncSession, version: str) -> None:
    """Record ``version`` in ``prompt_versions`` idempotently (master §19).

    Seeded once per active version so each session/run can be tied to the exact
    prompt set. A re-register is a no-op (ON CONFLICT DO NOTHING).
    """
    stmt = (
        pg_insert(PromptVersion)
        .values(version=version)
        .on_conflict_do_nothing(index_elements=[PromptVersion.version])
    )
    await session.execute(stmt)
    await session.commit()
