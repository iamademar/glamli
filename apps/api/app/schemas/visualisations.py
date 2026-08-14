"""Response model for the dataset histogram endpoint (plan 06).

The bin shape differs by attribute type (numeric: ``{lo,hi,count,byClass?}``;
nominal: ``{value,count,byClass?}``), so ``bins`` is a permissive list of dicts —
the WEKA payload is passed through verbatim for the frontend to render.
"""

from __future__ import annotations

from pydantic import BaseModel, ConfigDict, Field


class HistogramResponse(BaseModel):
    # Tolerate extra keys in the WEKA payload (e.g. binWidth) — pass through what we
    # model, ignore the rest, rather than 500 on an unmodelled field.
    # `populate_by_name` lets WEKA's camelCase payload populate the snake_case fields.
    model_config = ConfigDict(extra="ignore", populate_by_name=True)

    attribute: str
    type: str  # numeric | nominal
    missing: int | None = None
    bins: list[dict]

    # Present only when the request supplied a lo/hi sub-range: the range actually
    # applied, plus the rows excluded by it. `extra="ignore"` above means these MUST be
    # declared or they'd be silently dropped from the response.
    range_lo: float | None = Field(default=None, serialization_alias="rangeLo", alias="rangeLo")
    range_hi: float | None = Field(default=None, serialization_alias="rangeHi", alias="rangeHi")
    below_count: int | None = Field(
        default=None, serialization_alias="belowCount", alias="belowCount"
    )
    above_count: int | None = Field(
        default=None, serialization_alias="aboveCount", alias="aboveCount"
    )
