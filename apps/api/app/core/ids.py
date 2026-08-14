"""Server-generated, prefixed identifiers.

Prefixes make ids self-describing in logs and the admin timeline. No participant
names or PII ever appear in an id (master §10.2). Random suffixes use secrets for
collision resistance.
"""

from __future__ import annotations

import secrets


def _new(prefix: str, nbytes: int = 8) -> str:
    return f"{prefix}_{secrets.token_hex(nbytes)}"


def new_session_id() -> str:
    return _new("session")


def new_condition_run_id() -> str:
    return _new("condition")


def new_task_attempt_id() -> str:
    return _new("task")


def new_event_row_id() -> str:
    return _new("evt")


def new_participant_id() -> str:
    return _new("participant")


def new_user_id() -> str:
    return _new("user")


def new_auth_session_id() -> str:
    return _new("authsess")


def new_project_id() -> str:
    return _new("project")


def new_dataset_id() -> str:
    return _new("dataset")


def new_domain_spec_id() -> str:
    return _new("domainspec")


def new_dataset_familiarity_id() -> str:
    return _new("datasetfam")


def new_task_framing_proposal_id() -> str:
    return _new("taskframingprop")


def new_column_description_draft_id() -> str:
    return _new("coldescdraft")


def new_explore_column_narrative_draft_id() -> str:
    return _new("explnarrdraft")


def new_experiment_plan_id() -> str:
    return _new("expplan")


def new_model_run_id() -> str:
    return _new("modelrun")


def new_candidate_result_id() -> str:
    return _new("candidate")


def new_model_report_id() -> str:
    return _new("modelreport")


def new_prediction_id() -> str:
    return _new("pred")


def new_confidence_probe_id() -> str:
    return _new("cprobe")


def new_recovery_attempt_id() -> str:
    return _new("rec")


def new_request_id() -> str:
    return _new("req")


def new_agent_run_id() -> str:
    return _new("agentrun")


def new_llm_call_id() -> str:
    return _new("llmcall")


def new_tool_call_id() -> str:
    return _new("toolcall")


def new_chat_message_id() -> str:
    return _new("msg")


def new_expertise_assessment_id() -> str:
    return _new("expertise")


def new_expertise_evidence_id() -> str:
    return _new("evid")


def new_data_finding_id() -> str:
    return _new("finding")


def new_adaptation_event_id() -> str:
    return _new("adapt")


def new_explanation_preference_id() -> str:
    return _new("pref")
