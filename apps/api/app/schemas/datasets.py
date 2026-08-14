"""Request/response models for the dataset upload + profile endpoints (plan 05).

The response is deliberately shaped to drop into the frontend's ``ParsedFile``
(apps/web/src/api/types.ts): ``columns`` are ``{name, type}`` with WEKA's
``numeric|nominal`` mapped to the UI's ``numeric|categorical|boolean``, and
``preview`` is row-major (an array of cell arrays aligned to ``columns``), not the
object-per-row shape WEKA returns. camelCase on the wire matches the repo
convention and feeds the generated api.d.ts.
"""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field


class DatasetColumn(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    name: str
    # UI ColumnType: numeric | categorical | boolean
    type: str
    # WEKA-native attribute type: numeric | nominal | string | date. Kept alongside the
    # collapsed UI ``type`` so the /domain type-override dropdown can offer faithful,
    # WEKA-real conversions (the UI ``categorical`` erases the nominal/string/date split).
    weka_type: str | None = Field(default=None, serialization_alias="wekaType")
    # The WEKA-native types this column can be converted to (see type_override.py). Empty
    # when no conversion is offered (e.g. date). Lets the dropdown show only legal targets.
    convertible_to: list[str] = Field(
        default_factory=list, serialization_alias="convertibleTo"
    )
    # Nominal value set (categorical/boolean columns only) — drives the filter
    # value dropdown. Omitted for numeric columns.
    values: list[str] | None = None


class DatasetProfileResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    id: str
    status: str  # uploading | ready | failed
    name: str = Field(description="Original filename, for display")
    size: str = Field(description="Human-readable size, e.g. '12 KB'")
    rows: int
    cols: int
    blurb: str
    columns: list[DatasetColumn]
    # Row-major preview: each row is a list of cells ordered like `columns`.
    preview: list[list] = Field(default_factory=list)
    class_attribute: str | None = Field(default=None, serialization_alias="classAttribute")
    # Raw per-attribute summary stats (weka_dataset_summary.attributes), passed
    # through for the Explore subview; the frontend can ignore it on Upload.
    summary: list | None = None
    error: str | None = None


# --- Data Preview row filter (WEKA SubsetByExpression) -------------------------

FilterOperator = Literal[
    "eq", "neq", "gt", "gte", "lt", "lte",  # numeric
    "is", "is_not",  # categorical/boolean
    "is_missing", "not_missing",  # any type, no value
]


class FilterRule(BaseModel):
    column: str
    operator: FilterOperator
    value: str | float | None = None


class DatasetFilterRequest(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    rules: list[FilterRule] = Field(min_length=1, max_length=10)
    mode: Literal["all", "any"] = "all"
    # Cap on returned rows; weka_transform_preview supports at most 200.
    limit: int = Field(default=50, ge=1, le=200)


class DatasetFilterResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True)

    match_count: int = Field(serialization_alias="matchCount")
    total_count: int = Field(serialization_alias="totalCount")
    # True when match_count exceeds `limit`: the rows are then a seed-stable
    # random sample of the matches (in original order), not the first N.
    sampled: bool
    columns: list[DatasetColumn]
    # Row-major, aligned to `columns`; missing cells are null.
    rows: list[list] = Field(default_factory=list)
