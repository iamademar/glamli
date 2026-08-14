"""Prompt loader tests (plan 04 §4).

Every role and research component has a loadable v1 prompt; a missing prompt fails
loudly (a frozen build never silently substitutes a different prompt).
"""

from __future__ import annotations

import pytest

from app.agents.prompts import PromptNotFound, available_versions, load_prompt
from app.agents.roles import AgentRole
from app.config import settings


@pytest.mark.parametrize("role", [r.value for r in AgentRole])
def test_each_agent_role_has_a_loadable_prompt(role):
    text = load_prompt(role, settings.agent_prompt_version)
    assert text  # non-empty
    assert len(text) > 50


def test_satisfaction_prompt_loads_at_pinned_version():
    text = load_prompt("satisfaction", settings.satisfaction_evaluator_prompt_version)
    assert "rubric" in text.lower()


def test_assistant_chat_prompt_rules_out_hyperparameter_tuning():
    """GLAMLI runs every model on library defaults by design, and the Model Card says so.
    Without this in the prompt the assistant answers "how do I improve it?" with another
    toolkit's tuning knobs, sending a participant hunting for controls that don't exist —
    an observed failure, not a hypothetical one."""
    text = load_prompt("assistant_chat", settings.agent_prompt_version)
    assert "hyperparameter" in text.lower()
    assert "n_estimators" in text  # named as an example NOT to give


# The prompts that write prose ABOUT a single column. Each must ban the pronoun opener:
# this text is rendered detached from any heading (its own labelled modal block) and is
# quoted into the assistant composer, so "This column..." leaves the reader no referent.
#
# `column_descriptions` is currently dormant — /domain notes are flattened from the
# narratives agent (see column_descriptions_service) — but its prompt is kept in step so
# reviving it can't silently reintroduce the pronoun opener.
_COLUMN_PROSE_ROLES = [
    "explore_column_narratives",
    "feature_explanations",
    "column_descriptions",
]


@pytest.mark.parametrize("role", _COLUMN_PROSE_ROLES)
def test_column_prose_prompts_ban_the_pronoun_opener(role):
    text = load_prompt(role, settings.agent_prompt_version)

    # The ban itself, plus the pronouns it names.
    assert "naming the column explicitly" in text
    assert '"This column"' in text
    assert '"It"' in text
    # The worked contrast — models follow Good/Bad pairs far better than a bare rule.
    assert "Good:" in text and "Bad:" in text
    # The rationale, so the model generalises rather than pattern-matching the example.
    assert "self-contained" in text


def test_narratives_prompt_bans_the_opener_in_both_provenance_fields():
    """The narratives agent is the only split-output one: `grounded` and `theorized`
    each render in their own labelled block, so the ban must name both explicitly."""
    text = load_prompt("explore_column_narratives", settings.agent_prompt_version)
    assert "`grounded` and `theorized`" in text
    # These blocks are rendered as raw text in a <p> (no markdown renderer), so a
    # backticked name would show its backticks to the user.
    assert "not wrapped in backticks" in text


def test_type_questions_prompt_loads_and_covers_every_cast():
    """The Type-tab questions agent is scoped to one cast at a time, so its prompt must
    describe all three the Type tab can render — otherwise the model has no basis for
    asking about the controls actually on screen."""
    text = load_prompt("type_questions", settings.agent_prompt_version)
    assert "nominal (binned)" in text
    assert "nominal (categories)" in text
    assert "numeric" in text
    # Questions only — never answers (the chat agent answers them live).
    assert "not to answer them" in text


def test_missing_prompt_raises():
    with pytest.raises(PromptNotFound):
        load_prompt("eda_checklist", "v999-does-not-exist")


def test_available_versions_lists_v1():
    assert "v1" in available_versions("eda_checklist")
