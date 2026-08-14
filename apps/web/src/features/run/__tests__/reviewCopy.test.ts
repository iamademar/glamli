/**
 * The winning-model blurb keys off the exact participant-facing label the backend
 * emits (executor.py MODEL_LABELS → report.selectedModelLabel). These assert that
 * every label the backend can send resolves to a model-specific line rather than the
 * generic fallback — the guard against a label being renamed on only one side.
 */
import { describe, expect, it } from "vitest";

import { type ReviewCopyContext, foldMeanCopy, foldTickCopy, modelFamilyBlurb, reviewCopy } from "../reviewCopy";

const GENERIC = "pattern-finder that scored highest";

// Verbatim from apps/api/app/services/executor.py MODEL_LABELS (all 30 values).
const BACKEND_LABELS = [
  "Baseline (most-frequent)",
  "Decision tree",
  "Linear model",
  "Random forest",
  "Naive Bayes",
  "Bayesian network",
  "Support vector machine",
  "k-nearest neighbours",
  "Rule learner",
  "One rule",
  "Decision table",
  "Random tree",
  "Fast tree",
  "Boosted trees",
  "Bagged trees",
  "Neural network",
  "Rule list (PART)",
  "Logistic model tree",
  "Decision stump",
  "K-star neighbours",
  "Locally weighted learning",
  "Simple logistic",
  "Boosted stumps (LogitBoost)",
  "Random committee",
  "Random subspaces",
  "Streaming tree (Hoeffding)",
  "One-vs-rest linear",
  "Stochastic gradient descent",
  "Voted perceptron",
  "Multinomial Naive Bayes",
];

const TIERS = ["beginner", "intermediate", "advanced"] as const;

/** A clean-win classification run: accuracy 0.905 vs a 0.883 majority-class baseline. */
const CTX = (over: Partial<ReviewCopyContext> = {}): ReviewCopyContext => ({
  metricName: "Accuracy",
  metricInline: "accuracy",
  bestScore: "0.905",
  baselineScore: "0.883",
  bestDisplay: "0.905",
  baselineDisplay: "0.883",
  verdict: "yes",
  uplift: "+0.022",
  lowerIsBetter: false,
  taskType: "classification",
  majorityLabel: "no",
  majorityPct: 88,
  minorityLabel: "yes",
  minorityMissedPct: 38,
  folds: 5,
  candidateCount: 4,
  generalizes: "yes",
  cvMetricInline: "accuracy",
  cvRangeDisplay: "0.881 and 0.914",
  familiarity: null,
  ...over,
});

describe("reviewCopy q2", () => {
  it("keeps the question as the title in every tier — only the intro answers it", () => {
    expect(reviewCopy("beginner", CTX()).q2.title).toBe("Will it work on new data?");
    expect(reviewCopy("intermediate", CTX()).q2.title).toBe("How well does it generalize?");
    expect(reviewCopy("advanced", CTX()).q2.title).toBe("Does the model generalize reliably?");
  });

  it("opens with the verdict in every tier and band", () => {
    for (const tier of TIERS) {
      expect(reviewCopy(tier, CTX({ generalizes: "yes" })).q2.intro).toMatch(/^(Yes|Qualified)/);
      expect(reviewCopy(tier, CTX({ generalizes: "mostly" })).q2.intro).toMatch(
        /^(Mostly|Qualified yes)/,
      );
      expect(reviewCopy(tier, CTX({ generalizes: "no" })).q2.intro).toMatch(/^(No|Not reliably)/);
    }
  });

  it("varies the wording by tier for the same band", () => {
    const [b, i, a] = TIERS.map((t) => reviewCopy(t, CTX({ generalizes: "mostly" })).q2.intro);
    expect(new Set([b, i, a]).size).toBe(3);
  });

  it("falls back to describing the method when the band is unknown", () => {
    // Old runs carry a cvVariation block with no `gap`. The section must not assert a
    // verdict it cannot support — it says how the check was done, as it always did.
    const intro = reviewCopy("beginner", CTX({ generalizes: "unknown" })).q2.intro;
    expect(intro).toBe(
      "A model can just memorise its training rows. To check, it was re-trained 5 times, each time graded only on rows it had never seen.",
    );
    expect(intro).not.toMatch(/^(Yes|Mostly|Not reliably)/);
  });

  it("keeps the beginner register free of the jargon the other tiers use", () => {
    for (const generalizes of ["yes", "mostly", "no"] as const) {
      const beginner = reviewCopy("beginner", CTX({ generalizes })).q2.intro.toLowerCase();
      expect(beginner).not.toContain("fold");
      expect(beginner).not.toContain("cross-validat");
      expect(beginner).not.toContain("variance");
      expect(beginner).not.toContain(" sd ");
    }
    expect(reviewCopy("advanced", CTX({ generalizes: "mostly" })).q2.intro).toContain("fold");
  });

  it("names the CV metric, not the primary metric, when the two differ", () => {
    // The WEKA service scores folds in accuracy/rmse whatever the plan asked for. On an f1
    // run Q2 is describing a different quantity than Q1 and must not borrow its label.
    const intro = reviewCopy(
      "intermediate",
      CTX({ metricName: "Weighted F1", metricInline: "weighted F1", cvMetricInline: "accuracy" }),
    ).q2.intro;
    expect(intro).toContain("accuracy");
    expect(intro).not.toContain("weighted F1");
  });

  it("appends a familiarity clause without changing the verdict", () => {
    // The load-bearing guarantee: familiarity may add a reference point, never soften the
    // finding. Same run + same band => same opening verdict for every familiarity answer.
    for (const generalizes of ["yes", "mostly", "no"] as const) {
      const intros = (["familiar", "somewhat_familiar", "unfamiliar", null] as const).map(
        (familiarity) => reviewCopy("beginner", CTX({ generalizes, familiarity })).q2.intro,
      );
      const verdicts = intros.map((s) => s.split(". ")[0]);
      expect(new Set(verdicts).size).toBe(1);
      // ...and each answered familiarity really does add its own distinct clause.
      expect(new Set(intros).size).toBe(4);
    }
  });

  it("hands the judgement back when the user knows the data, and supplies it when they do not", () => {
    const familiar = reviewCopy("beginner", CTX({ generalizes: "mostly", familiarity: "familiar" }))
      .q2.intro;
    const unfamiliar = reviewCopy(
      "beginner",
      CTX({ generalizes: "mostly", familiarity: "unfamiliar" }),
    ).q2.intro;
    expect(familiar).toContain("You know this data better than I do");
    expect(unfamiliar).toContain("common and not a red flag");
  });

  it("drops the clause entirely when familiarity is unanswered or still loading", () => {
    const intro = reviewCopy("beginner", CTX({ generalizes: "mostly", familiarity: null })).q2.intro;
    expect(intro).not.toContain("undefined");
    expect(intro).not.toContain("null");
    expect(intro.trim()).toBe(intro);
    expect(intro).toMatch(/\.$/);
  });

  it("omits the clause on an unknown band — there is no finding to give a reference for", () => {
    const withFamiliarity = reviewCopy(
      "beginner",
      CTX({ generalizes: "unknown", familiarity: "unfamiliar" }),
    ).q2.intro;
    expect(withFamiliarity).not.toContain("red flag");
  });

  it("writes the beginner verdict as plain sentences, with no em-dash", () => {
    // Same register rule Q1 holds to: the beginner voice does not use em-dashes to stack
    // clauses. The other two tiers may.
    for (const generalizes of ["yes", "mostly", "no", "unknown"] as const) {
      for (const familiarity of ["familiar", "unfamiliar", null] as const) {
        expect(reviewCopy("beginner", CTX({ generalizes, familiarity })).q2.intro).not.toContain(
          "—",
        );
      }
    }
  });

  it("degrades cleanly when there is no fold range to quote", () => {
    for (const tier of TIERS) {
      const intro = reviewCopy(
        tier,
        CTX({ generalizes: "mostly", cvRangeDisplay: null, cvMetricInline: null }),
      ).q2.intro;
      expect(intro).not.toContain("undefined");
      expect(intro).not.toContain("null");
      expect(intro).not.toContain("()");
    }
  });
});

describe("reviewCopy q1", () => {
  it("keeps the question as the title in every tier — only the intro answers it", () => {
    expect(reviewCopy("beginner", CTX()).q1.title).toBe("Is this better than a simple guess?");
    expect(reviewCopy("intermediate", CTX()).q1.title).toBe(
      "Does the model outperform the baseline?",
    );
    expect(reviewCopy("advanced", CTX()).q1.title).toBe(
      "Does the model provide meaningful uplift over the baseline?",
    );
  });

  it("opens with the verdict in every tier and band", () => {
    for (const tier of TIERS) {
      expect(reviewCopy(tier, CTX({ verdict: "yes" })).q1.intro).toMatch(/^Yes/);
      expect(reviewCopy(tier, CTX({ verdict: "barely" })).q1.intro).toMatch(
        /^(Barely|Marginal)/,
      );
      expect(reviewCopy(tier, CTX({ verdict: "no" })).q1.intro).toMatch(/^No/);
    }
  });

  it("varies the wording by tier for the same verdict", () => {
    const [b, i, a] = TIERS.map((t) => reviewCopy(t, CTX()).q1.intro);
    expect(new Set([b, i, a]).size).toBe(3);
    expect(b).toContain("always guessing “no”");
    expect(i).toContain("0.905 accuracy against the baseline's 0.883");
    expect(a).toContain("uplift +0.022 across 4 candidates");
  });

  it("never raises metric provenance — Q1 asks a performance question", () => {
    // The metric IS fixed before training, but saying so here only lands for a reader who
    // already suspects it might not have been. That belongs on the Model Card, not Q1.
    for (const tier of TIERS) {
      for (const verdict of ["yes", "barely", "no"] as const) {
        expect(reviewCopy(tier, CTX({ verdict })).q1.intro).not.toMatch(
          /locked in before any model was trained|fixed as the primary metric|pre-registered|flatter/,
        );
      }
    }
  });

  it("writes the beginner verdict as plain sentences, with no em-dash", () => {
    for (const verdict of ["yes", "barely", "no"] as const) {
      for (const over of [{}, { majorityLabel: null }, { taskType: "regression" as const }]) {
        expect(reviewCopy("beginner", CTX({ verdict, ...over })).q1.intro).not.toContain("—");
      }
    }
  });

  it("never claims the metric was DERIVED — it is planner-proposed and user-editable", () => {
    // Only the timing is guaranteed by the code, so only the timing may be claimed.
    for (const tier of TIERS) {
      for (const verdict of ["yes", "barely", "no"] as const) {
        expect(reviewCopy(tier, CTX({ verdict })).q1.intro).not.toMatch(
          /derived|chosen by the system|selected by the system|automatically chosen/i,
        );
      }
    }
  });

  it("does not name a fold-variance statistic it never read", () => {
    // cvVariation is deliberately not consulted: its metric is fixed to accuracy/rmse.
    expect(reviewCopy("advanced", CTX({ verdict: "barely" })).q1.intro).not.toContain(
      "fold variance",
    );
  });

  describe("regression", () => {
    const REG = (over: Partial<ReviewCopyContext> = {}) =>
      CTX({
        metricName: "RMSE",
        metricInline: "RMSE",
        bestDisplay: "3.200",
        baselineDisplay: "4.100",
        uplift: "-0.900",
        lowerIsBetter: true,
        taskType: "regression",
        majorityLabel: null,
        majorityPct: null,
        ...over,
      });

    it("uses the error framing, never 'gets X right' or a named guess", () => {
      const intro = reviewCopy("beginner", REG()).q1.intro;
      expect(intro).toContain("typical miss is 3.200");
      expect(intro).not.toContain("right");
      expect(intro).not.toContain("undefined");
    });

    it("states the direction beside a negative uplift", () => {
      const intro = reviewCopy("advanced", REG()).q1.intro;
      expect(intro).toMatch(/^Yes:/);
      expect(intro).toContain("uplift -0.900 (lower is better)");
    });

    it("tells the intermediate reader that lower is better", () => {
      expect(reviewCopy("intermediate", REG()).q1.intro).toContain("Lower is better here");
    });
  });

  it("falls back cleanly when a classification run has no majority label", () => {
    const intro = reviewCopy("beginner", CTX({ majorityLabel: null })).q1.intro;
    expect(intro).toContain("the simple guess");
    expect(intro).not.toContain("undefined");
    expect(intro).not.toContain("“”");
    // Must NOT borrow regression's framing — this is still an accuracy, not an error.
    expect(intro).not.toContain("typical miss");
  });

  it("renders beginner percentages when the display strings carry them", () => {
    const intro = reviewCopy(
      "beginner",
      CTX({ bestDisplay: "90.5%", baselineDisplay: "88.3%" }),
    ).q1.intro;
    expect(intro).toContain("It gets 90.5% right");
    expect(intro).toContain("always guessing “no” gets 88.3%");
  });
});

describe("reviewCopy q3", () => {
  it("answers the beginner question by naming the mistake, not the chart", () => {
    const intro = reviewCopy("beginner", CTX()).q3.intro;
    // The answer — which class it gets wrong, and how often.
    expect(intro).toContain("misses “yes”");
    expect(intro).toContain("38%");
    // The old copy described the layout instead of answering; it must not come back.
    expect(intro).not.toContain("Every prediction lands in one of the buckets");
  });

  it("still names the rare class when the miss rate is unavailable", () => {
    const intro = reviewCopy("beginner", CTX({ minorityMissedPct: null })).q3.intro;
    expect(intro).toContain("“yes”");
    expect(intro).not.toContain("null");
    expect(intro).not.toContain("undefined");
    expect(intro).not.toContain("%");
  });

  it("falls back to the red cells when no minority class is known", () => {
    const intro = reviewCopy(
      "beginner",
      CTX({ minorityLabel: null, minorityMissedPct: null }),
    ).q3.intro;
    expect(intro).toContain("red cells");
    expect(intro).not.toContain("“”");
    expect(intro).not.toContain("undefined");
  });

  it("describes error growth rather than dot placement on a regression run", () => {
    const intro = reviewCopy("beginner", CTX({ taskType: "regression" })).q3.intro;
    expect(intro).toContain("misses by more");
    expect(intro).not.toContain("Each dot compares");
  });

  it("keeps the question as the title in every tier", () => {
    expect(reviewCopy("beginner", CTX()).q3.title).toBe("What does it usually get wrong?");
    expect(reviewCopy("intermediate", CTX()).q3.title).toBe("What errors does the model make?");
  });
});

describe("modelFamilyBlurb", () => {
  it("returns the beginner line plus the shared 'never saw' tail", () => {
    const blurb = modelFamilyBlurb("beginner", "Boosted trees", 7);
    expect(blurb).toContain("fix the mistakes of the ones before it");
    expect(blurb).toContain("7 candidates on rows it never saw during training.");
    expect(blurb).not.toContain(GENERIC);
  });

  it("varies the wording by tier for the same label", () => {
    const [b, i, a] = TIERS.map((t) => modelFamilyBlurb(t, "Random forest", 5));
    expect(new Set([b, i, a]).size).toBe(3);
    // Register climbs from plain analogy to method terminology.
    expect(b).toContain("team of decision trees");
    expect(a).toContain("bagged decision trees");
  });

  it("falls back to a tier-appropriate generic line for an unknown label", () => {
    expect(modelFamilyBlurb("beginner", "Some future model", 4)).toContain(GENERIC);
    expect(modelFamilyBlurb("advanced", "Some future model", 4)).toContain(
      "top-ranked candidate by the primary metric",
    );
    expect(modelFamilyBlurb("intermediate", "Some future model", 4)).toContain(
      "4 candidates on rows it never saw during training.",
    );
  });

  it.each(BACKEND_LABELS)("has a specific blurb for %s in every tier", (label) => {
    for (const tier of TIERS) {
      expect(modelFamilyBlurb(tier, label, 5)).not.toContain(GENERIC);
    }
  });
});

describe("foldTickCopy", () => {
  it("varies by tier for the same fold, echoing the fold and its score", () => {
    const [b, i, a] = TIERS.map((t) => foldTickCopy(t, 0, "0.901", "accuracy"));
    expect(new Set([b, i, a]).size).toBe(3);
    for (const text of [b, i, a]) {
      expect(text).toContain("0.901");
      expect(text).toContain("accuracy");
    }
  });

  it("keeps the beginner register free of the jargon the advanced text uses", () => {
    const beginner = foldTickCopy("beginner", 0, "0.901", "accuracy");
    const advanced = foldTickCopy("advanced", 0, "0.901", "accuracy");
    expect(beginner.toLowerCase()).toContain("practice test");
    expect(beginner.toLowerCase()).not.toContain("fold");
    expect(beginner.toLowerCase()).not.toContain("partition");
    expect(advanced.toLowerCase()).toContain("held-out partition");
  });

  it("names the fold ordinally within range and falls back past it", () => {
    expect(foldTickCopy("intermediate", 0, "0.9", "f1")).toContain("first");
    expect(foldTickCopy("intermediate", 2, "0.9", "f1")).toContain("third");
    // 11th fold (index 10) is past the ordinal table → numeric fallback.
    expect(foldTickCopy("intermediate", 10, "0.9", "f1")).toContain("fold 11");
  });
});

describe("foldMeanCopy", () => {
  it("varies by tier and echoes the mean score", () => {
    const [b, i, a] = TIERS.map((t) => foldMeanCopy(t, "0.890", "accuracy"));
    expect(new Set([b, i, a]).size).toBe(3);
    for (const text of [b, i, a]) {
      expect(text).toContain("0.890");
    }
    expect(b.toLowerCase()).toContain("average");
    expect(a.toLowerCase()).toContain("point estimate");
  });
});
