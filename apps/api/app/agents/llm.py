"""The GLAMLI chat model: Azure OpenAI in deployment, a local stand-in offline.

Plan 04 §1. Every study-frozen call is deterministic — temperature 0 — and almost
every participant-facing or research call wants a *structured* output validated
against a ``packages/contracts`` schema, so the two helpers here are:

- :func:`get_chat_model` — the configured chat model (cached).
- :func:`structured_model` — that model bound to a Pydantic schema, so a call
  returns a validated instance (or raises) rather than free text.

Two backends, selected from settings, never both:

1. **Azure OpenAI** when ``AZURE_OPENAI_ENDPOINT`` + ``AZURE_OPENAI_API_KEY`` +
   ``AZURE_OPENAI_DEPLOYMENT`` are set (deployment / Azure CI).
2. **A local OpenAI-compatible endpoint** when ``OPENAI_COMPATIBLE_BASE_URL`` +
   ``OPENAI_COMPATIBLE_MODEL`` are set (offline agent dev and the local test path).

If neither is configured, :func:`get_chat_model` raises :class:`LLMNotConfigured`.
That is deliberate: the app must *boot* with no LLM (Plan 03 guarantee), so the
model is constructed lazily on first agent use, not at import or startup. Tests
that exercise agent logic without a live model patch :func:`structured_model`.
"""

from __future__ import annotations

from functools import lru_cache
from typing import cast

from langchain_core.language_models.chat_models import BaseChatModel
from langchain_core.runnables import Runnable
from pydantic import BaseModel, SecretStr

from app.config import settings

# Study-frozen calls are deterministic (master §5.8).
_FROZEN_TEMPERATURE = 0.0


class LLMNotConfigured(RuntimeError):
    """No Azure OpenAI and no local stand-in are configured.

    Raised lazily on first agent use, never at boot — the app must start with no
    LLM (Plan 03). Configure Azure (deployment) or a local OpenAI-compatible
    endpoint (offline dev, see .env.example) to use the agent layer.
    """


def _azure_configured() -> bool:
    return bool(
        settings.azure_openai_endpoint
        and settings.azure_openai_api_key
        and settings.azure_openai_deployment
    )


def _local_configured() -> bool:
    return bool(settings.openai_compatible_base_url and settings.openai_compatible_model)


def llm_backend() -> str | None:
    """Return the active backend name (``"azure"`` | ``"local"``) or ``None``.

    Useful for health checks and the run manifest without constructing a client.
    """
    if _azure_configured():
        return "azure"
    if _local_configured():
        return "local"
    return None


def llm_model_version() -> str:
    """A stable identifier for the model in use, for the run manifest (master §19).

    For Azure this is the deployment name; for the local stand-in, the model name.
    ``"unconfigured"`` when neither is set (the app still boots).
    """
    if _azure_configured():
        return f"azure:{settings.azure_openai_deployment}"
    if _local_configured():
        return f"local:{settings.openai_compatible_model}"
    return "unconfigured"


@lru_cache(maxsize=8)
def _build_chat_model(max_tokens: int) -> BaseChatModel:
    """Construct the configured chat model with a specific completion-token cap.

    Azure takes precedence over the local stand-in so a deployment never
    accidentally talks to a dev endpoint. Raises :class:`LLMNotConfigured` when
    neither backend is set.

    Both backends are given an explicit ``timeout`` and ``max_tokens``: LangChain's
    OpenAI defaults are a 600s timeout plus retries, so an unbounded call can hang for
    many minutes against a throttled deployment. Cached per ``max_tokens`` so the
    common (default) path stays a singleton while a few agents that emit larger
    structured output can ask for a higher cap without rebuilding on every call.
    """
    if _azure_configured():
        from langchain_openai import AzureChatOpenAI

        # _azure_configured() guarantees these are set; assert for the type checker.
        assert settings.azure_openai_api_key is not None
        return AzureChatOpenAI(
            azure_endpoint=settings.azure_openai_endpoint,
            api_key=SecretStr(settings.azure_openai_api_key),
            api_version=settings.azure_openai_api_version,
            azure_deployment=settings.azure_openai_deployment,
            temperature=_FROZEN_TEMPERATURE,
            timeout=settings.llm_timeout_seconds,
            # `max_completion_tokens` is the alias langchain-openai declares for its
            # `max_tokens` field; both set the same thing, but only this one type-checks.
            max_completion_tokens=max_tokens,
        )

    if _local_configured():
        from langchain_openai import ChatOpenAI

        # Any OpenAI-compatible server (Ollama, vLLM, LM Studio …). The api_key is
        # often a throwaway for local servers, so default it rather than fail.
        assert settings.openai_compatible_model is not None  # _local_configured()
        return ChatOpenAI(
            base_url=settings.openai_compatible_base_url,
            api_key=SecretStr(settings.openai_compatible_api_key or "local-no-key"),
            model=settings.openai_compatible_model,
            temperature=_FROZEN_TEMPERATURE,
            timeout=settings.llm_timeout_seconds,
            # `max_completion_tokens` is the alias langchain-openai declares for its
            # `max_tokens` field; both set the same thing, but only this one type-checks.
            max_completion_tokens=max_tokens,
        )

    raise LLMNotConfigured(
        "No LLM backend configured. Set AZURE_OPENAI_* for deployment, or "
        "OPENAI_COMPATIBLE_BASE_URL + OPENAI_COMPATIBLE_MODEL for offline dev "
        "(see apps/api/.env.example)."
    )


def get_chat_model(max_tokens: int | None = None) -> BaseChatModel:
    """The configured chat model. Pass ``max_tokens`` to override the default
    completion-token cap (``settings.llm_max_tokens``) for an agent whose
    structured output is larger than the default; omit it for the shared default."""
    return _build_chat_model(max_tokens if max_tokens is not None else settings.llm_max_tokens)


def structured_model[SchemaT: BaseModel](
    schema: type[SchemaT], *, max_tokens: int | None = None
) -> Runnable[object, SchemaT]:
    """Return the chat model bound to ``schema`` for validated structured output.

    Invoking the returned runnable yields a validated ``schema`` instance. This is
    the only way agents should produce hand-off objects: the result is checked
    against the ``packages/contracts`` model before it is persisted or shown
    (master §6). Raises :class:`LLMNotConfigured` if no backend is set.

    Pass ``max_tokens`` to raise the completion-token cap for a schema whose output
    is larger than the shared default (e.g. one entry per column on a wide dataset)
    — otherwise the model truncates at ``settings.llm_max_tokens`` and the response
    fails to parse.
    """
    runnable = get_chat_model(max_tokens).with_structured_output(schema)
    return cast("Runnable[object, SchemaT]", runnable)


async def chat_completion(messages: list[tuple[str, str]]) -> str:
    """Return a free-text (non-structured) chat reply for ``messages``.

    ``messages`` is a list of ``(role, content)`` turns (``"system"`` | ``"human"`` |
    ``"assistant"``) — the LangChain tuple form. Unlike :func:`structured_model`,
    there is no schema: this is for the conversational assistant, whose output is
    plain prose shown directly in the chat panel. Routes through
    :func:`get_chat_model` so the lazy-construction and :class:`LLMNotConfigured`
    guarantees (the app boots with no LLM) still hold. The model's frozen
    ``temperature=0`` applies here too.
    """
    result = await get_chat_model().ainvoke(messages)
    content = result.content
    return content if isinstance(content, str) else str(content)
