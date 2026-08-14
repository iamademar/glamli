/**
 * RunResults — the done-state single-page 6-question review. Locks: the hero
 * (best model, verdict pill, stat tiles, and the per-tier tile cut: beginner 3 /
 * intermediate 5 / advanced all-with-no-toggle, recall ordered above CV), the six
 * question sections in the user's register (beginner default; per-class table is advanced-only), the
 * inline-expanding leaderboard (winner open by default, lazy card fetch on
 * expanding another row, verdict-only for the baseline), and the regression
 * variant (error plot, no class-balance / recall elements).
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CandidateResult, ModelCard, ModelReport, ModelRun } from "@/api/types";
import type { User } from "@/api/auth";

const getCandidateModelCard = vi.fn();
vi.mock("@/api/modelCards", () => ({
  getCandidateModelCard: (...args: unknown[]) => getCandidateModelCard(...args),
}));

const fetchMe = vi.fn();
vi.mock("@/api/auth", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchMe: (...args: unknown[]) => fetchMe(...args),
}));

// Q2's closing clause reads the dataset's recorded familiarity. There is no MSW in this
// suite and `global.fetch` is unstubbed, so an unmocked read would hit real fetch in jsdom.
// Spread over the original: the module also exports the types and the PUT.
const getDatasetFamiliarity = vi.fn();
vi.mock("@/api/datasetFamiliarity", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getDatasetFamiliarity: (...args: unknown[]) => getDatasetFamiliarity(...args),
}));

import { RunResults } from "../RunResults";

const ME: User = {
  id: "u1",
  email: "a@b.c",
  name: "A",
  mlExpertise: "beginner",
  createdAt: "2026-01-01T00:00:00Z",
};

const WINNER: CandidateResult = {
  id: "candidate_1",
  modelId: "ensemble",
  modelLabel: "Random forest",
  primaryMetricValue: 0.906,
  // Primary is accuracy (see REPORT); f1 + kappa are the user's chosen secondaries.
  secondaryMetrics: { f1: 0.874, kappa: 0.72 },
  cvVariation: {
    metric: "accuracy",
    folds: 10,
    scores: [0.901, 0.903, 0.904, 0.905, 0.906, 0.907, 0.907, 0.909, 0.911, 0.913],
    mean: 0.906,
    std: 0.003,
    min: 0.901,
    max: 0.913,
    // A tight spread and a small train-vs-CV gap — Q2's "yes" band.
    trainMean: 0.918,
    gap: 0.012,
  },
  rank: 1,
  isSelected: true,
  isBaseline: false,
  failed: false,
};

const RUNNER_UP: CandidateResult = {
  ...WINNER,
  id: "candidate_2",
  modelId: "tree",
  modelLabel: "Decision tree",
  primaryMetricValue: 0.898,
  cvVariation: null,
  rank: 2,
  isSelected: false,
};

const BASELINE: CandidateResult = {
  ...WINNER,
  id: "candidate_3",
  modelId: "baseline",
  modelLabel: "Baseline (most-frequent)",
  primaryMetricValue: 0.883,
  cvVariation: null,
  rank: 3,
  isSelected: false,
  isBaseline: true,
};

const CARD: ModelCard = {
  verdict: {
    status: "use_with_caution",
    headline: "Good accuracy, but struggles with minority-class recall.",
    explanation: "Use it where false negatives are less critical.",
  },
  minorityClassRecall: { classLabel: "yes", recall: 0.38, actual: 5289, found: 2010, missed: 3279 },
  confusionMatrix: [
    [38939, 983],
    [3279, 2010],
  ],
  classLabels: ["no", "yes"],
  baseline: { answer: "It beat the baseline.", groundedIn: ["baseline accuracy = 0.883"], computed: true },
  generalization: { answer: "Cross-validated on unseen folds.", groundedIn: [], computed: true },
  metricFit: { answer: "accuracy was fixed before training.", groundedIn: [], computed: true },
  errors: { answer: "Confusion matrix shown.", groundedIn: [], computed: true },
  leakage: { answer: "duration is flagged.", groundedIn: [], computed: false },
  features: { answer: "Top column was duration.", groundedIn: [], computed: true },
  usefulness: { answer: "Fine when reliable 'no' answers are the goal.", groundedIn: [], computed: false },
  documentation: { answer: "Steps are persisted.", groundedIn: [], computed: false },
  cvVariation: {
    answer: "Across 10 folds accuracy barely moved (sd 0.003).",
    groundedIn: [],
    computed: true,
  },
  overfitting: { answer: "The learning curve has plateaued.", groundedIn: [], computed: true },
  featureRanking: null,
  residualPoints: null,
  reviewSections: null,
};

const TREE_CARD: ModelCard = {
  ...CARD,
  verdict: {
    status: "needs_review",
    headline: "Close behind, and easier to inspect.",
    explanation: "A fair trade if explainability matters.",
  },
};

const BASELINE_CARD: ModelCard = {
  ...CARD,
  verdict: {
    status: "baseline_only",
    headline: "This is the floor other models are compared against.",
    explanation: "It always answers the most common class.",
  },
  minorityClassRecall: null,
  confusionMatrix: null,
  classLabels: null,
};

const REPORT: ModelReport = {
  selectedModelId: "ensemble",
  selectedModelLabel: "Random forest",
  primaryMetricName: "accuracy",
  primaryMetricValue: 0.906,
  baselineMetricValue: 0.883,
  confusionMatrix: [
    [38939, 983],
    [3279, 2010],
  ],
  classDistribution: { no: 39922, yes: 5289 },
  residualSummary: null,
  featureRanking: [
    { index: 1, attribute: "duration", merit: 0.104 },
    { index: 2, attribute: "poutcome", merit: 0.042 },
  ],
  // Null on runs from this version onward: the overfitting signal moved to the
  // per-fold train-vs-CV gap, so no learning curve is computed. Older rows still
  // carry one, which is why the field and its reader survive.
  learningCurve: null,
  diagnostics: null,
  limitations: ["The dataset may have class imbalance."],
  warnings: [],
};

const RUN: ModelRun = {
  id: "run_1",
  experimentPlanId: "plan_1",
  datasetId: "dataset_1",
  studySessionId: "session_1",
  status: "completed",
  stage: null,
  errorCode: null,
  errorMessage: null,
  report: REPORT,
  candidates: [WINNER, RUNNER_UP, BASELINE],
};

function cardByCandidate(id: unknown): ModelCard {
  if (id === "candidate_2") return TREE_CARD;
  if (id === "candidate_3") return BASELINE_CARD;
  return CARD;
}

function renderResults(run: ModelRun = RUN, report: ModelReport = REPORT) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <RunResults run={run} report={report} onAdvancePredict={vi.fn()} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  getCandidateModelCard.mockReset();
  getCandidateModelCard.mockImplementation((_runId, candidateId) =>
    Promise.resolve(cardByCandidate(candidateId)),
  );
  fetchMe.mockReset();
  fetchMe.mockResolvedValue(ME);
  getDatasetFamiliarity.mockReset();
  // Default to unanswered — the state every assertion on Q2's bare verdict relies on.
  getDatasetFamiliarity.mockResolvedValue(null);
});

describe("RunResults", () => {
  it("renders the hero and six beginner-register sections", async () => {
    renderResults();

    // Hero: best model + stat tiles ("Random forest" also appears as its Q1 row).
    expect(screen.getAllByText("Random forest").length).toBeGreaterThan(0);
    // Beginner hero shows the primary metric as a PERCENTAGE (accuracy is a proportion),
    // matching the Q1 sentence below it. The raw decimals still appear in the leaderboard
    // rows, so these must be asserted on the tiles specifically or they pass either way.
    const heroText = Array.from(document.querySelectorAll(".rr-stat-tiles"))
      .map((el) => el.textContent ?? "")
      .join(" ");
    expect(heroText).toContain("90.6%");
    expect(heroText).toContain("88.3%");
    // The primary/baseline tiles carry no bare decimal. The CV tile deliberately still
    // does ("0.906 ± 0.007"): its metric is fixed to accuracy/rmse by the WEKA service and
    // need not be the primary one, so percenting it off primaryMetricName would be wrong.
    expect(heroText).toMatch(/Accuracy90\.6%on the hold-out rows/);
    expect(heroText).toMatch(/Baseline88\.3%/);

    // Verdict pill lands once the winner's card resolves.
    await waitFor(() =>
      expect(
        screen.getByText(/Use with caution: Good accuracy, but struggles/),
      ).toBeInTheDocument(),
    );
    // Minority-recall stat tile. Also echoed as a chip in the open winner row, though for
    // this beginner fixture that chip sits behind the row's "Show the numbers" toggle —
    // it is in the DOM (rendered [hidden], not conditionally) so getAllByText still sees it.
    expect(screen.getAllByText("38%").length).toBeGreaterThan(0);

    // The six beginner question titles.
    expect(screen.getByText("Is this better than a simple guess?")).toBeInTheDocument();
    expect(screen.getByText("Will it work on new data?")).toBeInTheDocument();
    expect(screen.getByText("What does it usually get wrong?")).toBeInTheDocument();
    expect(screen.getByText("Where does it struggle?")).toBeInTheDocument();
    expect(screen.getByText("What is it learning from?")).toBeInTheDocument();
    expect(screen.getByText("Should you use this model?")).toBeInTheDocument();

    // The hero's verdict pill carries the card's LLM headline. (The leaderboard ROW no
    // longer does — its prose is the deterministic tier-varied sentence; see the
    // progressive-disclosure tests in Leaderboard.test.tsx.)
    expect(
      screen.getAllByText(/Good accuracy, but struggles with minority-class recall/).length,
    ).toBeGreaterThan(0);
    // Confusion matrix cells (formatted with thousands separators).
    expect(screen.getByText("38,939")).toBeInTheDocument();
    // Feature bars render ("duration" is the top-ranked column). Leakage messaging has
    // been removed from /run: no "⚠ leakage?" bar tag and no "Possible target leakage" card.
    expect(screen.getAllByText("duration").length).toBeGreaterThan(0);
    expect(screen.queryByText("⚠ leakage?")).not.toBeInTheDocument();
    expect(screen.queryByText("⚠ Possible target leakage")).not.toBeInTheDocument();
    // Limitations card.
    expect(screen.getByText(/class imbalance/)).toBeInTheDocument();
    // Q6 cards.
    expect(screen.getByText("Good fit when")).toBeInTheDocument();
    expect(screen.getByText("Not yet, if")).toBeInTheDocument();

    // Beginner: NO advanced-only per-class metrics table.
    expect(screen.queryByText("Per-class metrics · hold-out")).not.toBeInTheDocument();
  });

  it("shows friendly metric labels and the winner's secondary metrics", async () => {
    renderResults();

    // Primary metric is "accuracy" → friendly label "Accuracy" (not the raw id). It shows
    // in the hero tile and the leaderboard subtitle.
    expect(screen.getAllByText("Accuracy").length).toBeGreaterThan(0);
    expect(
      screen.getByText(/Accuracy on hold-out · click a row for its review/),
    ).toBeInTheDocument();

    // Secondary metrics (f1 + kappa) surface as hero tiles with friendly labels + values.
    expect(screen.getAllByText("Weighted F1").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Cohen's kappa").length).toBeGreaterThan(0);
    expect(screen.getAllByText("0.874").length).toBeGreaterThan(0);
    expect(screen.getAllByText("0.720").length).toBeGreaterThan(0);
    // "for context" note distinguishes the secondary tiles from the primary.
    expect(screen.getAllByText("for context").length).toBe(2);

    // The leaderboard's verdict foot is gone: it restated Q1's verdict and numbers, and
    // repeated these same secondaries a third time. The tiles above are their home now.
    expect(screen.queryByText(/Also: Weighted F1/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Verdict:/)).not.toBeInTheDocument();

    // The winner's row is open by default; once its card resolves the expansion renders
    // secondary chips too, so "Weighted F1" appears both as a hero tile and a row chip.
    // For this beginner fixture the row chip is behind the nested toggle, but rendered
    // [hidden] rather than conditionally, so it still counts here.
    await waitFor(() =>
      expect(screen.getAllByText("Weighted F1").length).toBeGreaterThan(1),
    );
  });

  it("renders a focusable fold tick per CV fold that reveals tier-worded copy on hover", async () => {
    const user = userEvent.setup();
    renderResults();

    // Q2 fold-spread strip: one interactive tick per fold score, plus the mean.
    await waitFor(() =>
      expect(document.querySelectorAll(".mc-foldspread-tick").length).toBe(
        WINNER.cvVariation!.scores.length,
      ),
    );
    const ticks = document.querySelectorAll<HTMLButtonElement>(".mc-foldspread-tick");
    // Beginner register on the first tick's aria-label, echoing that fold's score.
    expect(ticks[0]).toHaveAttribute("aria-label", expect.stringContaining("practice test"));
    expect(ticks[0].getAttribute("aria-label")).toContain("0.901");

    // No tooltip until hover; hovering the first tick opens the popover.
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    await user.hover(ticks[0]);
    expect(screen.getByRole("tooltip")).toHaveTextContent("practice test");
    await user.unhover(ticks[0]);
    await waitFor(() => expect(screen.queryByRole("tooltip")).not.toBeInTheDocument());
  });

  it("words the fold tick in the advanced register for advanced users", async () => {
    fetchMe.mockResolvedValue({ ...ME, mlExpertise: "advanced" });
    renderResults();

    // Wait for the `me` query to resolve so the strip re-renders in the advanced
    // register (before it resolves, tierOf(undefined) defaults to beginner).
    await waitFor(() =>
      expect(
        document.querySelector<HTMLButtonElement>(".mc-foldspread-tick")?.getAttribute("aria-label"),
      ).toContain("held-out partition"),
    );
    const tick = document.querySelector<HTMLButtonElement>(".mc-foldspread-tick")!;
    expect(tick.getAttribute("aria-label")).not.toContain("practice test");
  });

  it("shows the advanced-only per-class table and advanced titles for advanced users", async () => {
    fetchMe.mockResolvedValue({ ...ME, mlExpertise: "advanced" });
    renderResults();

    await waitFor(() =>
      expect(screen.getByText("Per-class metrics · hold-out")).toBeInTheDocument(),
    );
    expect(
      screen.getByText("Does the model provide meaningful uplift over the baseline?"),
    ).toBeInTheDocument();
    // precision for "yes" = 2010 / (983 + 2010) = 0.672
    expect(screen.getByText("0.672")).toBeInTheDocument();
  });

  it("beginner sees three hero stat tiles with the rest behind More detail", async () => {
    renderResults();

    // Wait on the recall tile, not the toggle: the toggle is already there at 5 tiles
    // (before the card resolves), and asserting then would read a pre-recall ordering.
    await waitFor(() =>
      expect(document.querySelector(".rr-stat-tiles")!.textContent).toContain("38%"),
    );

    const groups = document.querySelectorAll(".rr-stat-tiles");
    expect(groups.length).toBe(2);
    expect(groups[0].querySelectorAll(".rr-stat-tile").length).toBe(3);
    expect(groups[1].hasAttribute("hidden")).toBe(true);

    // Priority order: recall outranks CV, so the beginner's third tile is the weak-recall
    // warning and the fold spread is what gets deferred.
    expect(groups[0].textContent).toContain("38%");
    expect(groups[0].textContent).not.toContain("CV mean");
    expect(groups[1].textContent).toContain("CV mean");

    expect(screen.getByRole("button", { name: /More detail \(3\)/ })).toBeInTheDocument();
  });

  it("expanding More detail reveals the remaining tiles and relabels the toggle", async () => {
    const user = userEvent.setup();
    renderResults();

    // Settle the card query first so the tile set is final before toggling.
    await waitFor(() => expect(screen.getAllByText("38%").length).toBeGreaterThan(0));

    const btn = screen.getByRole("button", { name: /More detail/ });
    expect(btn).toHaveAttribute("aria-expanded", "false");
    expect(btn).toHaveAttribute("aria-controls", "rr-stat-extra");
    // Chrome, not content: point-and-ask skips the toggle so clicking it while armed
    // expands the tiles rather than seeding a question about "More detail".
    expect(btn).toHaveAttribute("data-no-ask");
    expect(document.querySelector("#rr-stat-extra")!.hasAttribute("hidden")).toBe(true);

    await user.click(btn);

    expect(btn).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("button", { name: /Less detail/ })).toBeInTheDocument();
    expect(document.querySelector("#rr-stat-extra")!.hasAttribute("hidden")).toBe(false);

    // Collapsing again restores the closed state.
    await user.click(btn);
    expect(btn).toHaveAttribute("aria-expanded", "false");
    expect(document.querySelector("#rr-stat-extra")!.hasAttribute("hidden")).toBe(true);
  });

  it("intermediate sees five hero stat tiles up front", async () => {
    fetchMe.mockResolvedValue({ ...ME, mlExpertise: "intermediate" });
    renderResults();

    // Wait on the recall tile so both the me query (tier) and the card query have settled:
    // at 5 tiles the visible group is momentarily 5 with nothing hidden.
    await waitFor(() =>
      expect(document.querySelector(".rr-stat-tiles")!.textContent).toContain("38%"),
    );
    expect(document.querySelectorAll(".rr-stat-tiles")[0].querySelectorAll(".rr-stat-tile").length)
      .toBe(5);
    expect(document.querySelector("#rr-stat-extra")!.querySelectorAll(".rr-stat-tile").length).toBe(1);
    expect(screen.getByRole("button", { name: /More detail \(1\)/ })).toBeInTheDocument();
  });

  it("advanced sees every hero stat tile with no disclosure", async () => {
    fetchMe.mockResolvedValue({ ...ME, mlExpertise: "advanced" });
    renderResults();

    // "38%" waits on the card query too, so the count can't be read at a transient 5.
    await waitFor(() => expect(screen.getAllByText("38%").length).toBeGreaterThan(0));

    expect(document.querySelectorAll(".rr-stat-tiles").length).toBe(1);
    expect(document.querySelectorAll(".rr-stat-tile").length).toBe(6);
    expect(screen.queryByRole("button", { name: /More detail/ })).not.toBeInTheDocument();
  });

  it("answers Q1 with a verdict for a beginner, in percentages", () => {
    // No waitFor needed: tierOf(undefined) is "beginner", so this is the pre-resolution
    // default as well as the fixture's tier.
    renderResults();

    // The question is the title; the intro ANSWERS it rather than setting up the sum.
    expect(screen.getByText("Is this better than a simple guess?")).toBeInTheDocument();
    expect(
      screen.getByText(
        /^Yes\. It gets 90\.6% right, where always guessing “no” gets 88\.3%\. A real gain, not a rounding difference\.$/,
      ),
    ).toBeInTheDocument();
    // Q1 answers the performance question and stops: no metric-provenance clause.
    expect(screen.queryByText(/locked in before any model was trained/)).not.toBeInTheDocument();
  });

  it("answers Q1 with the uplift for an advanced user", async () => {
    fetchMe.mockResolvedValue({ ...ME, mlExpertise: "advanced" });
    renderResults();

    // Fixture is 0.906 vs 0.883 → uplift +0.023. Advanced never percents.
    await waitFor(() =>
      expect(
        screen.getByText(
          /^Yes: 0\.906 vs 0\.883 accuracy, uplift \+0\.023 across 3 candidates on the same hold-out\.$/,
        ),
      ).toBeInTheDocument(),
    );
    expect(screen.queryByText(/pre-registered/)).not.toBeInTheDocument();
  });

  it("reads a hairline win as Barely rather than Yes", () => {
    // 0.884 vs 0.883 is a win by `beat`, but only 0.1% relative — below the marginal cut.
    const closeReport: ModelReport = { ...REPORT, primaryMetricValue: 0.884 };
    renderResults(
      { ...RUN, report: closeReport, candidates: [{ ...WINNER, primaryMetricValue: 0.884 }] },
      closeReport,
    );

    expect(
      screen.getByText(/^Barely\. It gets 88\.4% right, where always guessing “no” gets 88\.3%/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Yes\. It gets/)).not.toBeInTheDocument();
  });

  it("never percents an error metric, and drops the guessing frame for regression", () => {
    // The single most important consequence of isPercentMetric: an RMSE of 1.2 is in the
    // target's units, so "120.0%" would be nonsense.
    const regReport: ModelReport = {
      ...REPORT,
      primaryMetricName: "rmse",
      primaryMetricValue: 1.2,
      baselineMetricValue: 2.0,
      confusionMatrix: null,
      classDistribution: null,
    };
    getCandidateModelCard.mockResolvedValue({
      ...CARD,
      minorityClassRecall: null,
      confusionMatrix: null,
      classLabels: null,
      residualPoints: null,
    });
    renderResults(
      { ...RUN, report: regReport, candidates: [{ ...WINNER, primaryMetricValue: 1.2 }] },
      regReport,
    );

    expect(
      screen.getByText(
        /^Yes\. Its typical miss is 1\.200, where always guessing the average misses by 2\.000/,
      ),
    ).toBeInTheDocument();
    const heroText = Array.from(document.querySelectorAll(".rr-stat-tiles"))
      .map((el) => el.textContent ?? "")
      .join(" ");
    expect(heroText).toContain("1.200");
    expect(heroText).not.toContain("120.0%");
  });

  it("renders no disclosure when there are fewer tiles than the tier's cut", async () => {
    // Regression with no CV and no secondaries: primary + baseline only, which is under
    // even the beginner cut of 3, so the toggle must not render.
    const regReport: ModelReport = {
      ...REPORT,
      primaryMetricName: "rmse",
      primaryMetricValue: 1.2,
      baselineMetricValue: 2.0,
      confusionMatrix: null,
      classDistribution: null,
    };
    const thinWinner: CandidateResult = {
      ...WINNER,
      primaryMetricValue: 1.2,
      cvVariation: null,
      secondaryMetrics: {},
    };
    getCandidateModelCard.mockResolvedValue({
      ...CARD,
      minorityClassRecall: null,
      confusionMatrix: null,
      classLabels: null,
      residualPoints: null,
    });
    renderResults(
      { ...RUN, report: regReport, candidates: [thinWinner, RUNNER_UP, BASELINE] },
      regReport,
    );

    await waitFor(() => expect(document.querySelectorAll(".rr-stat-tile").length).toBe(2));
    expect(document.querySelectorAll(".rr-stat-tiles").length).toBe(1);
    expect(document.querySelector("#rr-stat-extra")).toBeNull();
    expect(screen.queryByRole("button", { name: /More detail/ })).not.toBeInTheDocument();
  });

  it("lazy-fetches a candidate's card when its row is expanded; baseline gets verdict only", async () => {
    const user = userEvent.setup();
    renderResults();

    // On load only the winner's card (+ the proposal) is fetched.
    await waitFor(() => expect(getCandidateModelCard).toHaveBeenCalledWith("run_1", "candidate_1"));
    expect(getCandidateModelCard).not.toHaveBeenCalledWith("run_1", "candidate_2");

    // The row's prose is the deterministic beginner-register sentence, not the card's
    // LLM headline — but it only renders once that card resolves (it needs the recall).
    await user.click(screen.getByRole("button", { name: /Decision tree/ }));
    await waitFor(() =>
      expect(screen.getByText(/0\.015 better than just guessing/)).toBeInTheDocument(),
    );
    expect(getCandidateModelCard).toHaveBeenCalledWith("run_1", "candidate_2");

    // Baseline expansion: the card's own floor verdict, no prose sentence and no chips.
    await user.click(screen.getByRole("button", { name: /Baseline \(most-frequent\)/ }));
    await waitFor(() =>
      expect(
        screen.getByText(/This is the floor other models are compared against/),
      ).toBeInTheDocument(),
    );
    expect(document.querySelectorAll(".rr-row-detail .rr-chip-stat").length).toBe(0);
    expect(document.querySelector(".rr-chip-disclosure")).toBeNull();
  });

  it("renders the regression variant: error plot, no recall or class-balance elements", async () => {
    const regReport: ModelReport = {
      ...REPORT,
      primaryMetricName: "rmse",
      primaryMetricValue: 1.2,
      baselineMetricValue: 2.0,
      confusionMatrix: null,
      classDistribution: null,
    };
    const regCard: ModelCard = {
      ...CARD,
      minorityClassRecall: null,
      confusionMatrix: null,
      classLabels: null,
      residualPoints: [
        { index: 0, actual: 1, predicted: 1.1, residual: -0.1 },
        { index: 1, actual: 2, predicted: 1.8, residual: 0.2 },
      ],
    };
    getCandidateModelCard.mockResolvedValue(regCard);
    renderResults({ ...RUN, report: regReport }, regReport);

    // Regression mistake plot renders once the card lands.
    await waitFor(() => expect(document.querySelector(".mc-errorplot")).toBeInTheDocument());
    // No class-balance bar, no minority-recall strip, no per-class table.
    expect(document.querySelector(".rr-balance-bar")).toBeNull();
    expect(document.querySelector(".mc-mistakes-ministats")).toBeNull();
    expect(screen.queryByText("Per-class metrics · hold-out")).not.toBeInTheDocument();
  });

  it("renders the §05 attention card when featureAttention is present, not the flat bars", () => {
    const attnReport: ModelReport = {
      ...REPORT,
      featureAttention: {
        taskType: "classification",
        classLabels: ["no", "yes"],
        focusClass: "yes",
        baseRates: { no: 0.75, yes: 0.25 },
        features: [
          {
            attribute: "duration",
            index: 3,
            merit: 0.104,
            bins: [
              {
                label: "Over 4 min",
                kind: "numeric",
                lo: 240,
                hi: 600,
                count: 4,
                rates: { no: 0.72, yes: 0.28 },
              },
            ],
          },
        ],
      },
    };
    renderResults({ ...RUN, report: attnReport }, attnReport);

    // The interactive attention card renders (a bin rate is shown)...
    expect(document.querySelector(".rr-att-card")).toBeInTheDocument();
    expect(screen.getByText(/^28% say “yes”/)).toBeInTheDocument();
    // ...and the flat FeatureBars fallback does NOT.
    expect(document.querySelector(".mc-featurebars")).toBeNull();
  });

  it("treats a LOWER error metric as beating the baseline (rmse/mae direction)", async () => {
    // Winner rmse 1.2 vs baseline 2.0: a lower error is BETTER, so the verdict must be
    // "yes", the winner must not be badged "below baseline", and its vs-baseline delta
    // must read as a positive improvement (+0.800).
    const regReport: ModelReport = {
      ...REPORT,
      primaryMetricName: "rmse",
      primaryMetricValue: 1.2,
      baselineMetricValue: 2.0,
      confusionMatrix: null,
      classDistribution: null,
    };
    // Runner-up rmse also below the baseline error (still an improvement), and a losing
    // model whose error EXCEEDS the baseline (the only "below baseline" case for rmse).
    const regWinner = { ...WINNER, primaryMetricValue: 1.2 };
    const regRunnerUp = { ...RUNNER_UP, primaryMetricValue: 1.5 };
    const regBaseline = { ...BASELINE, primaryMetricValue: 2.0 };
    const regCard: ModelCard = {
      ...CARD,
      minorityClassRecall: null,
      confusionMatrix: null,
      classLabels: null,
      residualPoints: null,
    };
    getCandidateModelCard.mockResolvedValue(regCard);
    const run = {
      ...RUN,
      report: regReport,
      candidates: [regWinner, regRunnerUp, regBaseline],
    };
    renderResults(run, regReport);

    // Q1 reads "yes" with the error-metric phrasing: a lower typical miss is the win.
    // (This verdict used to live in the leaderboard foot as well; that duplicate is gone.)
    await waitFor(() =>
      expect(
        screen.getByText(
          /^Yes\. Its typical miss is 1\.200, where always guessing the average misses by 2\.000\./,
        ),
      ).toBeInTheDocument(),
    );
    // The winner (and runner-up) are NOT below baseline; nothing carries that badge.
    // Beginner register (the fixture user's tier), so the pill reads "below the bar".
    expect(screen.queryByText("below the bar")).not.toBeInTheDocument();
    // The winner's vs-baseline chip shows the improvement as a positive delta.
    await waitFor(() =>
      expect(screen.getByText("+0.800")).toBeInTheDocument(),
    );
  });

  it("badges a HIGHER-error model as below baseline for an error metric", async () => {
    const regReport: ModelReport = {
      ...REPORT,
      primaryMetricName: "rmse",
      primaryMetricValue: 1.2,
      baselineMetricValue: 2.0,
      confusionMatrix: null,
      classDistribution: null,
    };
    // A model whose error (2.5) is WORSE than the baseline floor (2.0).
    const worseThanFloor = {
      ...RUNNER_UP,
      primaryMetricValue: 2.5,
    };
    const regWinner = { ...WINNER, primaryMetricValue: 1.2 };
    const regBaseline = { ...BASELINE, primaryMetricValue: 2.0 };
    getCandidateModelCard.mockResolvedValue({
      ...CARD,
      minorityClassRecall: null,
      confusionMatrix: null,
      classLabels: null,
      residualPoints: null,
    });
    renderResults(
      { ...RUN, report: regReport, candidates: [regWinner, worseThanFloor, regBaseline] },
      regReport,
    );

    // Beginner register (the fixture user's tier) words the pill "below the bar".
    await waitFor(() => expect(screen.getByText("below the bar")).toBeInTheDocument());
  });

  it("answers Q2 with a verdict rather than only describing the method", () => {
    // The WINNER fixture has a small train-vs-CV gap and a tight fold spread: a "yes".
    renderResults();
    expect(screen.getByText(/^Yes\. It did about as well on rows it had never seen/)).
      toBeInTheDocument();
  });

  it("reads a wide train-vs-CV gap as a failure to generalise", () => {
    const memoriser = {
      ...WINNER,
      cvVariation: { ...WINNER.cvVariation!, trainMean: 0.99, gap: 0.084 },
    };
    renderResults({ ...RUN, candidates: [memoriser, RUNNER_UP, BASELINE] });
    expect(screen.getByText(/^Not reliably\./)).toBeInTheDocument();
    expect(screen.getByText(/memorised part of its training data/)).toBeInTheDocument();
  });

  it("falls back to the method description when the run has no train-vs-CV gap", () => {
    // Runs predating the per-fold resubstitution pass. Must not assert a verdict.
    const oldRun = {
      ...WINNER,
      cvVariation: { ...WINNER.cvVariation!, trainMean: undefined, gap: undefined },
    };
    renderResults({ ...RUN, candidates: [oldRun, RUNNER_UP, BASELINE] });
    expect(screen.getByText(/^A model can just memorise its training rows\./)).toBeInTheDocument();
  });

  it("appends the familiarity clause once the answer has loaded, and not before", async () => {
    getDatasetFamiliarity.mockResolvedValue({
      datasetId: "dataset_1",
      overallFamiliarity: "familiar",
      familiarityNote: null,
    });
    renderResults();

    // First paint: the GET is still in flight, so the clause is absent rather than
    // rendering against a not-yet-loaded null.
    expect(screen.queryByText(/You know this data better than I do/)).not.toBeInTheDocument();

    await waitFor(() =>
      expect(screen.getByText(/You know this data better than I do/)).toBeInTheDocument(),
    );
    // The verdict itself is unchanged by familiarity — it stays a numeric judgement.
    expect(screen.getByText(/^Yes\. It did about as well on rows it had never seen/)).
      toBeInTheDocument();
  });
});
