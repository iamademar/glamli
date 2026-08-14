"""Workflow stages (master §5.1).

The five visible stages plus a terminal ``complete`` pseudo-stage. The workflow
rail in the UI shows only upload→predict; ``complete`` is not a page (master §5.1
"No sixth stage is added"). Explore is a subview of Upload, not a stage, and does
not appear here.
"""

from __future__ import annotations

from enum import StrEnum


class Stage(StrEnum):
    UPLOAD = "upload"
    DOMAIN = "domain"
    SETUP = "setup"
    RUN = "run"
    PREDICT = "predict"
    COMPLETE = "complete"  # terminal; not a UI page


#: Stages shown in the workflow rail (upload → predict).
VISIBLE_STAGES: tuple[Stage, ...] = (
    Stage.UPLOAD,
    Stage.DOMAIN,
    Stage.SETUP,
    Stage.RUN,
    Stage.PREDICT,
)
