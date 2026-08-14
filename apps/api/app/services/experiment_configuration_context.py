"""Domain/Setup configuration pre-fetch shared by the persistent chat assistant.

Companion to :mod:`weka_facts`: where that module grounds answers in the dataset's
verified schema/summary, this module grounds answers in what the participant has
actually decided (or not yet decided) during the Domain and Setup stages — the
confirmed problem framing and experiment plan, alongside the system's original
recommendations for comparison (master §16 grounding policy applies equally here:
state only what the records contain, never invent a value).

Straight DB reads only, via the same ``get_latest`` helpers each stage's own service
already exposes — no MCP calls are involved, so (unlike :mod:`weka_facts`) there is no
``AgentRole`` allowlist to enforce and no ``tool_calls`` telemetry to log, mirroring how
``model_card_service`` and ``task_framing_service`` read prior-stage rows silently.
"""

from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.column_description_draft import ColumnDescriptionDraft
from app.models.domain import DomainSpecification
from app.models.experiment_plan import ExperimentPlan
from app.models.task_framing_proposal import TaskFramingProposal
from app.services import (
    column_description_draft_service,
    domain_spec_service,
    experiment_plan_service,
    task_framing_proposal_service,
)


async def prefetch_facts(session: AsyncSession, dataset_id: str) -> dict:
    """Gather the latest Domain/Setup rows for ``dataset_id`` (any may be None).

    Uses each stage's existing ``get_latest`` helper — highest-version row for the
    versioned tables (``DomainSpecification``, ``ExperimentPlan``), the single upserted
    row for the cached-recommendation tables (``TaskFramingProposal``,
    ``ColumnDescriptionDraft``). ``ExperimentPlan`` intentionally uses the latest
    version regardless of ``confirmed`` — an in-progress Setup draft should still be
    visible to chat, not just a confirmed plan."""
    domain_spec = await domain_spec_service.get_latest(session, dataset_id)
    task_framing = await task_framing_proposal_service.get_latest(session, dataset_id)
    column_drafts = await column_description_draft_service.get_latest(session, dataset_id)
    experiment_plan = await experiment_plan_service.get_latest(session, dataset_id)
    return {
        "domain_spec": domain_spec,
        "task_framing_proposal": task_framing,
        "column_description_draft": column_drafts,
        "experiment_plan": experiment_plan,
    }


def _domain_spec_lines(domain_spec: DomainSpecification | None) -> list[str]:
    if domain_spec is None:
        return ["The participant has not confirmed a domain specification yet."]
    lines = [
        f"- Task type: {domain_spec.task_type or '(not set)'}",
        f"- Target column: {domain_spec.target_column or '(not set)'}",
        f"- Business goal: {domain_spec.business_goal or '(not set)'}",
        f"- Success priority: {domain_spec.success_priority or '(not set)'}",
        f"- Costly false positive: {domain_spec.costly_false_positive}",
        f"- Costly false negative: {domain_spec.costly_false_negative}",
        f"- Excluded columns: {domain_spec.excluded_columns or []}",
        f"- Possible leakage columns: {domain_spec.possible_leakage_columns or []}",
        f"- Possible leakage reasons: {domain_spec.possible_leakage_reasons or []}",
        f"- Assumptions: {domain_spec.assumptions or []}",
    ]
    if domain_spec.columns:
        lines.append(f"- Per-column roles/descriptions: {domain_spec.columns}")
    return lines


def _task_framing_lines(proposal: TaskFramingProposal | None) -> list[str]:
    if proposal is None:
        return ["No system recommendation was generated for this dataset yet."]
    return [
        f"- Business goal: {proposal.business_goal}",
        f"- Task type: {proposal.task_type}",
        f"- Target column: {proposal.target_column or '(not detected)'}",
        f"- Prediction unit: {proposal.prediction_unit}",
        f"- Positive class: {proposal.positive_class or '(not set)'}",
        f"- Success priority: {proposal.success_priority}",
        f"- Possible leakage columns: {proposal.possible_leakage_columns or []}",
        f"- Possible leakage reasons: {proposal.possible_leakage_reasons or []}",
        f"- Assumptions: {proposal.assumptions or []}",
        f"- Clarification required: {proposal.clarification_required}",
        f"- Clarification question: {proposal.clarification_question or '(none)'}",
    ]


def _column_description_lines(draft: ColumnDescriptionDraft | None) -> list[str]:
    if draft is None:
        return ["No column descriptions have been drafted yet."]
    return [f"- Drafted column notes: {draft.descriptions}"]


def _experiment_plan_lines(plan: ExperimentPlan | None) -> list[str]:
    if plan is None:
        return ["No experiment plan has been created yet."]
    return [
        f"- Confirmed: {plan.confirmed}",
        f"- Task type: {plan.task_type or '(not set)'}",
        f"- Target column: {plan.target_column or '(not set)'}",
        f"- Evaluation method: {plan.evaluation_method or '(not set)'}",
        f"- CV folds: {plan.cv_folds}",
        f"- Split seed: {plan.split_seed}",
        f"- Split train percent: {plan.split_train_percent}",
        f"- Split preserve order: {plan.split_preserve_order}",
        f"- Primary metric: {plan.primary_metric or '(not set)'}",
        f"- Secondary metrics: {plan.secondary_metrics or []}",
        f"- Excluded columns: {plan.excluded_columns or []}",
        f"- Preprocessing steps: {plan.preprocessing_steps or []}",
        f"- Preprocessing rationale: {plan.preprocessing_rationale or {}}",
        f"- Candidate model ids: {plan.candidate_model_ids or []}",
        f"- Limitations: {plan.limitations or []}",
        f"- Rationale: {plan.rationale or '(none)'}",
    ]


def _experiment_plan_recommended_lines(plan: ExperimentPlan | None) -> list[str]:
    if plan is None:
        return ["No experiment plan has been created yet, so no original recommendation exists."]
    return [
        f"- Recommended evaluation method: {plan.recommended_evaluation_method or '(not recorded on this plan)'}",
        f"- Recommended preprocessing steps: {plan.recommended_preprocessing_steps or '(not recorded on this plan)'}",
        f"- Recommended preprocessing rationale: {plan.recommended_preprocessing_rationale or '(not recorded on this plan)'}",
        f"- Recommended model ids: {plan.recommended_model_ids or '(not recorded on this plan)'}",
    ]


def facts_prompt(facts: dict) -> str:
    """Render Domain/Setup state as a system turn.

    Confirmed configuration first (most likely to be current), the original system
    recommendation second (for "why did it suggest X" questions). A missing row renders
    an explicit "not yet" fact rather than being silently omitted, so the assistant can
    correctly tell the participant a stage hasn't been reached yet."""
    lines = [
        "Domain stage — confirmed specification (DomainSpecification):",
        *_domain_spec_lines(facts.get("domain_spec")),
        "",
        "Domain stage — original system recommendation (TaskFramingProposal):",
        *_task_framing_lines(facts.get("task_framing_proposal")),
        "",
        "Domain stage — drafted column descriptions (ColumnDescriptionDraft):",
        *_column_description_lines(facts.get("column_description_draft")),
        "",
        "Setup stage — current experiment plan (ExperimentPlan):",
        *_experiment_plan_lines(facts.get("experiment_plan")),
        "",
        "Setup stage — original system recommendation (ExperimentPlan.recommended_*):",
        *_experiment_plan_recommended_lines(facts.get("experiment_plan")),
    ]
    return "\n".join(lines)
