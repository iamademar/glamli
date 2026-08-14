"""Shared per-candidate diagnostic derivations.

Extracted from ``executor.py`` so a second consumer (the Model Card service) can
derive the same class-distribution facts from a candidate's already-persisted
``raw_evaluation`` without duplicating the logic.
"""

from __future__ import annotations


def class_distribution(evaluation: dict) -> dict[str, int] | None:
    """Derive class counts from the confusion matrix + class labels, if present."""
    matrix = evaluation.get("confusionMatrix")
    labels = evaluation.get("classLabels")
    if not matrix or not labels or len(matrix) != len(labels):
        return None
    return {str(labels[i]): int(sum(row)) for i, row in enumerate(matrix)}


def minority_class_recall(evaluation: dict) -> dict | None:
    """Recall for the minority class of a BINARY classification confusion matrix.

    Derived from the same already-persisted ``confusionMatrix``/``classLabels``
    keys as :func:`class_distribution` — no new WEKA call. The minority class is
    whichever row has the smaller row-sum (fewer actual instances); a tie is
    broken by taking the first row. Returns ``None`` for anything but exactly 2
    classes, a missing/malformed matrix, or a degenerate (zero-row-sum) class —
    regression and multi-class candidates simply omit this stat everywhere it's
    used.

    Return shape serves both call sites that need it (the Model Card's verdict
    metric-grid card and its mistakes-section mini-stats — the SAME numbers in
    both places): ``{"class_label": str, "recall": float, "actual": int,
    "found": int, "missed": int}``.
    """
    matrix = evaluation.get("confusionMatrix")
    labels = evaluation.get("classLabels")
    if not matrix or not labels or len(matrix) != 2 or len(labels) != 2:
        return None
    row_sums = [sum(row) for row in matrix]
    if any(s == 0 for s in row_sums):
        return None
    minority_idx = 0 if row_sums[0] <= row_sums[1] else 1
    actual = row_sums[minority_idx]
    found = matrix[minority_idx][minority_idx]
    return {
        "class_label": str(labels[minority_idx]),
        "recall": round(found / actual, 3),
        "actual": int(actual),
        "found": int(found),
        "missed": int(actual - found),
    }
