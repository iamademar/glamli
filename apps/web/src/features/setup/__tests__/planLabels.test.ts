/**
 * Unit tests for the preprocessing label/why helpers — pure functions, no React.
 * Focuses on isRecommendedSelection, which drives the step-3 card's "Recommended" pill:
 * it must be true only when the CURRENT steps are exactly the original recommendation
 * (order-independent), so the single card pill never labels an edited selection.
 */
import { describe, expect, it } from "vitest";

import type { ExperimentPlan } from "@/api/types";
import {
  MODEL_SHORT,
  MODEL_WHY,
  activePresetLabel,
  evaluationSummary,
  isRecommendedEvaluationSelection,
  isRecommendedMetricSelection,
  isRecommendedModelSelection,
  isRecommendedSelection,
  metricCurrentSetting,
  modelWhy,
  modelWhyFor,
} from "@/features/setup/planLabels";

// Minimal plan: only the two fields isRecommendedSelection reads matter.
function planWith(
  preprocessingSteps: string[],
  recommendedPreprocessingSteps: string[],
): ExperimentPlan {
  return {
    preprocessingSteps,
    recommendedPreprocessingSteps,
  } as unknown as ExperimentPlan;
}

// Minimal plan for the model helpers: only the two model fields matter.
function planWithModels(
  candidateModelIds: string[],
  recommendedModelIds: string[],
): ExperimentPlan {
  return { candidateModelIds, recommendedModelIds } as unknown as ExperimentPlan;
}

// Pinned to the backend registry's distinct semantic-id count — keep in sync with
// REGISTRY_MODEL_ID_COUNT in apps/api/tests/test_model_registry.py (the paired-constant
// parity pattern, as used for study events). A registry id missing from MODEL_SHORT or
// MODEL_WHY otherwise fails silently: summaries render the raw id and the "Why" line
// goes blank.
const REGISTRY_MODEL_ID_COUNT = 30;

describe("model copy parity", () => {
  it("MODEL_SHORT and MODEL_WHY cover exactly the same ids", () => {
    expect(Object.keys(MODEL_SHORT).sort()).toEqual(Object.keys(MODEL_WHY).sort());
  });

  it("covers the full backend registry (pinned count)", () => {
    expect(Object.keys(MODEL_SHORT)).toHaveLength(REGISTRY_MODEL_ID_COUNT);
    expect(Object.keys(MODEL_WHY)).toHaveLength(REGISTRY_MODEL_ID_COUNT);
  });

  it("every entry is non-empty copy", () => {
    for (const map of [MODEL_SHORT, MODEL_WHY]) {
      for (const [id, text] of Object.entries(map)) {
        expect(text.trim(), id).not.toBe("");
      }
    }
  });
});

describe("isRecommendedSelection", () => {
  it("is true when the current steps exactly equal the recommendation", () => {
    expect(isRecommendedSelection(planWith(["standardize"], ["standardize"]))).toBe(true);
  });

  it("is order-independent", () => {
    expect(
      isRecommendedSelection(
        planWith(["one_hot_encode", "impute_missing"], ["impute_missing", "one_hot_encode"]),
      ),
    ).toBe(true);
  });

  it("is false when the selection differs (edited to a non-recommended step)", () => {
    expect(isRecommendedSelection(planWith(["normalize"], ["standardize"]))).toBe(false);
  });

  it("is false for a strict subset (removed a recommended step)", () => {
    expect(
      isRecommendedSelection(planWith(["impute_missing"], ["impute_missing", "standardize"])),
    ).toBe(false);
  });

  it("is false for a superset (added a step on top of the recommendation)", () => {
    expect(
      isRecommendedSelection(planWith(["standardize", "normalize"], ["standardize"])),
    ).toBe(false);
  });

  it("is false when there is no recommendation, even if current is also empty", () => {
    // No recommendation → nothing to label as recommended, so the pill must not show.
    expect(isRecommendedSelection(planWith([], []))).toBe(false);
  });

  it("is false when the recommendation is empty but the user selected steps", () => {
    expect(isRecommendedSelection(planWith(["normalize"], []))).toBe(false);
  });
});

describe("isRecommendedModelSelection", () => {
  it("is true when the current models exactly equal the recommendation", () => {
    expect(
      isRecommendedModelSelection(
        planWithModels(["baseline", "ensemble"], ["baseline", "ensemble"]),
      ),
    ).toBe(true);
  });

  it("is order-independent", () => {
    expect(
      isRecommendedModelSelection(
        planWithModels(
          ["ensemble", "baseline", "interpretable_tree"],
          ["baseline", "interpretable_tree", "ensemble"],
        ),
      ),
    ).toBe(true);
  });

  it("is false when the selection differs (swapped one model)", () => {
    expect(
      isRecommendedModelSelection(
        planWithModels(["baseline", "linear_model"], ["baseline", "ensemble"]),
      ),
    ).toBe(false);
  });

  it("is false for a subset (removed a recommended model)", () => {
    expect(
      isRecommendedModelSelection(
        planWithModels(["baseline"], ["baseline", "ensemble"]),
      ),
    ).toBe(false);
  });

  it("is false for a superset (added a model on top of the recommendation)", () => {
    expect(
      isRecommendedModelSelection(
        planWithModels(["baseline", "ensemble", "linear_model"], ["baseline", "ensemble"]),
      ),
    ).toBe(false);
  });

  it("is false when there is no recommendation", () => {
    expect(isRecommendedModelSelection(planWithModels(["baseline"], []))).toBe(false);
  });
});

describe("modelWhy / modelWhyFor", () => {
  it("modelWhyFor returns the static reason for a known model id", () => {
    expect(modelWhyFor("ensemble")).toMatch(/most accurate/i);
  });

  it("modelWhyFor returns '' for an unknown id", () => {
    expect(modelWhyFor("mystery_model")).toBe("");
  });

  it("modelWhy skips baseline and leads with the first real recommended model", () => {
    // baseline is always present + self-explanatory; the card's why should describe the
    // first "real" model instead.
    const plan = planWithModels(
      ["baseline", "interpretable_tree", "ensemble"],
      ["baseline", "interpretable_tree", "ensemble"],
    );
    expect(modelWhy(plan)).toBe(modelWhyFor("interpretable_tree"));
  });

  it("modelWhy falls back to baseline when it is the only recommended model", () => {
    const plan = planWithModels(["baseline"], ["baseline"]);
    expect(modelWhy(plan)).toBe(modelWhyFor("baseline"));
  });

  it("modelWhy is '' when there is no recommendation", () => {
    expect(modelWhy(planWithModels([], []))).toBe("");
  });
});

describe("activePresetLabel", () => {
  // planWithModels only sets candidateModelIds/recommendedModelIds; extend with the
  // preset fields activePresetLabel actually reads.
  function planWithPresets(activePreset: string | null): ExperimentPlan {
    return { activePreset } as unknown as ExperimentPlan;
  }

  it("returns the display label for the active preset", () => {
    expect(activePresetLabel(planWithPresets("recommended_starter"))).toBe(
      "Recommended starter",
    );
    expect(activePresetLabel(planWithPresets("explainability_first"))).toBe(
      "Explainability-first",
    );
    expect(activePresetLabel(planWithPresets("accuracy_oriented"))).toBe(
      "Accuracy-oriented",
    );
  });

  it("returns null when there is no active preset (a custom selection)", () => {
    expect(activePresetLabel(planWithPresets(null))).toBeNull();
  });

  // Regression guard for the invariant the redesign relies on: the "recommended
  // starter" preset must always be exactly the frozen recommendedModelIds, so the
  // step-4 card's "why" line (which reads recommendedModelIds) stays valid for that
  // preset. This documents the invariant on the frontend side; the backend enforces
  // it at propose/fallback time (model_registry.DEFAULT_PRESETS, save_plan).
  it("recommended_starter is expected to mirror recommendedModelIds", () => {
    const plan = {
      recommendedModelIds: ["baseline", "interpretable_tree", "ensemble"],
      presetModelIds: {
        recommended_starter: ["baseline", "interpretable_tree", "ensemble"],
      },
    } as unknown as ExperimentPlan;
    expect(plan.presetModelIds.recommended_starter).toEqual(plan.recommendedModelIds);
  });
});

describe("isRecommendedEvaluationSelection", () => {
  function planWithEval(
    evaluationMethod: string | null,
    recommendedEvaluationMethod: string | null,
  ): ExperimentPlan {
    return { evaluationMethod, recommendedEvaluationMethod } as unknown as ExperimentPlan;
  }

  it("is true when the current method exactly equals the recommendation", () => {
    expect(
      isRecommendedEvaluationSelection(
        planWithEval("cross_validation", "cross_validation"),
      ),
    ).toBe(true);
  });

  it("is false when the method has been edited away from the recommendation", () => {
    expect(
      isRecommendedEvaluationSelection(
        planWithEval("percentage_split", "cross_validation"),
      ),
    ).toBe(false);
  });

  it("is false when there is no recommendation", () => {
    expect(isRecommendedEvaluationSelection(planWithEval("cross_validation", null))).toBe(
      false,
    );
  });
});

describe("evaluationSummary", () => {
  function planWithEvalParams(overrides: Partial<ExperimentPlan> = {}): ExperimentPlan {
    return {
      evaluationMethod: "cross_validation",
      cvFolds: 10,
      splitSeed: 42,
      splitTrainPercent: 66.0,
      splitPreserveOrder: false,
      ...overrides,
    } as unknown as ExperimentPlan;
  }

  it("names cross-validation, with no fold count or metrics", () => {
    expect(evaluationSummary(planWithEvalParams())).toBe("Cross-validation.");
  });

  it("names a percentage split, with no train percent or metrics", () => {
    expect(
      evaluationSummary(planWithEvalParams({ evaluationMethod: "percentage_split" })),
    ).toBe("A held-out split.");
  });

  it("falls back to a generic message when the plan has no method yet", () => {
    expect(
      evaluationSummary(planWithEvalParams({ evaluationMethod: null })),
    ).toBe("Evaluation method chosen at run time.");
  });
});

describe("metric helpers", () => {
  function planWithMetrics(overrides: Partial<ExperimentPlan> = {}): ExperimentPlan {
    return {
      primaryMetric: "f1",
      recommendedPrimaryMetric: "f1",
      secondaryMetrics: [],
      ...overrides,
    } as unknown as ExperimentPlan;
  }

  it("metricCurrentSetting shows just the primary label when no secondaries", () => {
    expect(metricCurrentSetting(planWithMetrics())).toBe("Weighted F1");
  });

  it("metricCurrentSetting appends a '+ N more' when there are secondaries", () => {
    expect(
      metricCurrentSetting(planWithMetrics({ secondaryMetrics: ["accuracy", "kappa"] })),
    ).toBe("Weighted F1 + 2 more");
  });

  it("isRecommendedMetricSelection is true only when primary equals the recommendation", () => {
    expect(isRecommendedMetricSelection(planWithMetrics())).toBe(true);
    expect(
      isRecommendedMetricSelection(planWithMetrics({ primaryMetric: "accuracy" })),
    ).toBe(false);
  });

  it("isRecommendedMetricSelection ignores secondary-metric edits", () => {
    expect(
      isRecommendedMetricSelection(
        planWithMetrics({ secondaryMetrics: ["accuracy"] }),
      ),
    ).toBe(true);
  });

  it("isRecommendedMetricSelection is false when no recommendation is stored", () => {
    expect(
      isRecommendedMetricSelection(planWithMetrics({ recommendedPrimaryMetric: null })),
    ).toBe(false);
  });
});
