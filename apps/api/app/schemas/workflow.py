"""Response model for the workflow-state endpoint.

Gives the frontend rail everything it needs to lock: the current stage, the
stages it may move to, and why any reachable stage is blocked.

It also carries the ids of the artefacts the gate resolved on the way to those
answers (dataset, confirmed plan, completed run). The client's working state is
sessionStorage-backed and is reset when a project is opened in a fresh tab or
after visiting another project; these ids are what let it rebuild itself from the
server rather than showing an empty stage over a rail that says otherwise.
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class WorkflowStateResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    current_stage: str = Field(serialization_alias="currentStage")
    allowed_transitions: list[str] = Field(serialization_alias="allowedTransitions")
    blocked: dict[str, str] = Field(
        description="Reachable-but-blocked target stage -> human reason"
    )

    # Rehydration ids: the artefacts this session resolved to, for a client rebuilding
    # its working state. All None on a session that has not got that far yet.
    dataset_id: str | None = Field(default=None, serialization_alias="datasetId")
    experiment_plan_id: str | None = Field(
        default=None,
        serialization_alias="experimentPlanId",
        description="The latest CONFIRMED plan; an unconfirmed proposal is not runnable.",
    )
    model_run_id: str | None = Field(default=None, serialization_alias="modelRunId")
