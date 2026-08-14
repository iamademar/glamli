/**
 * Leaderboard — the §Q1 progressive disclosure. Locks the three layers and the tier split:
 * every verdict-bearing number is stated in the Layer-2 PROSE for all tiers (so beginner's
 * empty chip cut gates nothing), the Layer-3 chips are cut 0 / 3 / all with the nested
 * toggle only when something is actually deferred, chips are ordered recall-above-CV, the
 * pills are tier-worded, and the nested toggle stays a sibling of the row button.
 */
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MlExpertise } from "@/api/auth";
import type { CandidateResult, ModelCard, ModelReport } from "@/api/types";

const getCandidateModelCard = vi.fn();
vi.mock("@/api/modelCards", () => ({
  getCandidateModelCard: (...args: unknown[]) => getCandidateModelCard(...args),
}));

const emit = vi.fn();
vi.mock("@/lib/telemetryClient", () => ({
  emit: (...args: unknown[]) => emit(...args),
}));

import { Leaderboard } from "../Leaderboard";

/* ------------------------------------------------------------ fixtures --- */

const WINNER: CandidateResult = {
  id: "candidate_1",
  modelId: "ensemble",
  modelLabel: "Random forest",
  primaryMetricValue: 0.905,
  secondaryMetrics: { f1: 0.893, kappa: 0.429 },
  cvVariation: {
    metric: "accuracy",
    folds: 5,
    scores: [0.903, 0.904, 0.905, 0.906, 0.907],
    mean: 0.905,
    std: 0.002,
    min: 0.903,
    max: 0.907,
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
  modelLabel: "Logistic model tree",
  primaryMetricValue: 0.904,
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
  secondaryMetrics: {},
  rank: 3,
  isSelected: false,
  isBaseline: true,
};

const REPORT: ModelReport = {
  selectedModelId: "ensemble",
  selectedModelLabel: "Random forest",
  primaryMetricName: "accuracy",
  primaryMetricValue: 0.905,
  baselineMetricValue: 0.883,
  confusionMatrix: [
    [38939, 983],
    [3279, 2010],
  ],
  classDistribution: { no: 39922, yes: 5289 },
  residualSummary: null,
  limitations: [],
  warnings: [],
};

/** recall 0.37 → the "poor" band; delta +0.022 → "small". */
const CARD: ModelCard = {
  verdict: {
    status: "use_with_caution",
    headline: "Best score, but weak on the minority class.",
    explanation: "Use it where false negatives are cheap.",
  },
  minorityClassRecall: { classLabel: "yes", recall: 0.37, actual: 5289, found: 1957, missed: 3332 },
  confusionMatrix: null,
  classLabels: null,
  baseline: { answer: "", groundedIn: [], computed: true },
  generalization: { answer: "", groundedIn: [], computed: true },
  metricFit: { answer: "Accuracy was fixed before training.", groundedIn: [], computed: true },
  errors: { answer: "", groundedIn: [], computed: true },
  leakage: { answer: "", groundedIn: [], computed: false },
  features: { answer: "", groundedIn: [], computed: true },
  usefulness: { answer: "", groundedIn: [], computed: false },
  documentation: { answer: "", groundedIn: [], computed: false },
  cvVariation: null,
  overfitting: null,
  featureRanking: null,
  residualPoints: null,
  reviewSections: null,
};

const BASELINE_CARD: ModelCard = {
  ...CARD,
  verdict: {
    status: "baseline_only",
    headline: "This is the floor other models are compared against.",
    explanation: "It always answers the most common class.",
  },
  minorityClassRecall: null,
};

function renderBoard(
  tier: MlExpertise = "beginner",
  candidates: CandidateResult[] = [WINNER, RUNNER_UP, BASELINE],
  report: ModelReport = REPORT,
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <Leaderboard
        runId="run_1"
        report={report}
        candidates={candidates}
        winnerCard={CARD}
        tier={tier}
        metricNameLabel="Accuracy"
      />
    </QueryClientProvider>,
  );
}

/** The winner's row is open on mount; its chips land once the card query resolves. */
const winnerChips = () => waitFor(() => expect(chipCount()).toBeGreaterThan(0));
const chipCount = () => document.querySelectorAll(".rr-row-detail .rr-chip-stat").length;
const visibleChips = () =>
  document.querySelectorAll(".rr-row-detail .rr-row-chips:not([hidden]) .rr-chip-stat");

beforeEach(() => {
  getCandidateModelCard.mockReset();
  getCandidateModelCard.mockImplementation((_runId: string, candidateId: string) =>
    Promise.resolve(candidateId === "candidate_3" ? BASELINE_CARD : CARD),
  );
  emit.mockReset();
});

describe("Leaderboard progressive disclosure", () => {
  it("beginner: states every verdict-bearing number in the prose, defers all chips", async () => {
    renderBoard("beginner");
    await winnerChips();

    // Layer 2 — uplift, recall and CV spread are all in the sentence, in words.
    expect(screen.getByText(/0\.022 better than just guessing/)).toBeInTheDocument();
    expect(screen.getByText(/catches about 37 of every 100 real “yes” rows/)).toBeInTheDocument();
    expect(screen.getByText(/5 separate practice tests/)).toBeInTheDocument();

    // Layer 3 — nothing surfaced: the cut is 0, so every chip is behind the toggle.
    expect(visibleChips().length).toBe(0);
    expect(screen.getByRole("button", { name: /Show the numbers \(5\)/ })).toBeInTheDocument();
  });

  it("wires the nested disclosure's aria and toggles it both ways", async () => {
    const user = userEvent.setup();
    renderBoard("beginner");
    await winnerChips();

    const toggle = screen.getByRole("button", { name: /Show the numbers/ });
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(toggle).toHaveAttribute("aria-controls", "rr-chips-candidate_1");

    // The panel exists while collapsed (rendered [hidden]) so aria-controls resolves.
    const panel = document.querySelector("#rr-chips-candidate_1")!;
    expect(panel).not.toBeNull();
    expect(panel.hasAttribute("hidden")).toBe(true);

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(panel.hasAttribute("hidden")).toBe(false);
    expect(screen.getByRole("button", { name: /Hide the numbers/ })).toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(panel.hasAttribute("hidden")).toBe(true);
  });

  it("intermediate: surfaces the three first-order chips, defers F1 and kappa", async () => {
    renderBoard("intermediate");
    await winnerChips();

    await waitFor(() => expect(visibleChips().length).toBe(3));
    expect(document.querySelectorAll("#rr-chips-candidate_1 .rr-chip-stat").length).toBe(2);
    expect(screen.getByRole("button", { name: /More metrics \(2\)/ })).toBeInTheDocument();

    // Priority order: recall (risk-bearing) is above the fold, the context metrics are not.
    const shown = document.querySelector(".rr-row-detail .rr-row-chips:not([hidden])")!;
    expect(shown.textContent).toMatch(/recall/);
    expect(shown.textContent).not.toMatch(/Weighted F1/);

    // Its register keeps the same facts, differently worded.
    expect(screen.getByText(/0\.022 above the baseline/)).toBeInTheDocument();
    expect(screen.getByText(/finds 1,957 of 5,289 and misses 3,332/)).toBeInTheDocument();
  });

  it("advanced: shows every chip up front with no nested disclosure", async () => {
    renderBoard("advanced");
    await winnerChips();

    await waitFor(() => expect(visibleChips().length).toBe(5));
    expect(document.querySelector(".rr-chip-disclosure")).toBeNull();
    expect(document.querySelector("#rr-chips-candidate_1")).toBeNull();

    // Terse register, numbers unglossed.
    expect(screen.getByText(/0\.905 Accuracy, \+0\.022 vs baseline/)).toBeInTheDocument();
    expect(document.querySelectorAll(".rr-chip-gloss").length).toBe(0);
  });

  it("glosses chip values for beginner and intermediate only", async () => {
    const { unmount } = renderBoard("beginner");
    await winnerChips();
    // recall 0.37 → "poor" band; delta +0.022 → "small".
    await waitFor(() => expect(screen.getByText("misses about 2 in 3")).toBeInTheDocument());
    expect(screen.getByText("a small win")).toBeInTheDocument();
    expect(screen.getByText("very steady")).toBeInTheDocument();
    unmount();

    renderBoard("intermediate");
    await waitFor(() => expect(screen.getByText("misses most of them")).toBeInTheDocument());
    expect(screen.getByText("modest uplift")).toBeInTheDocument();
  });

  it("words the pills per tier and carries the delta for advanced", async () => {
    const { unmount } = renderBoard("beginner");
    await waitFor(() =>
      expect(screen.getByText("best score, with a catch")).toBeInTheDocument(),
    );
    expect(screen.getByText("close second")).toBeInTheDocument();
    expect(screen.getByText("the bar to beat")).toBeInTheDocument();
    unmount();

    const second = renderBoard("intermediate");
    await waitFor(() => expect(screen.getByText("use with caution")).toBeInTheDocument());
    expect(screen.getByText("runner-up")).toBeInTheDocument();
    expect(screen.getByText("floor, not a model")).toBeInTheDocument();
    second.unmount();

    renderBoard("advanced");
    // The runner-up's pill carries its uplift; the winner's states the verdict instead.
    await waitFor(() => expect(screen.getByText("runner-up +0.021")).toBeInTheDocument());
    expect(screen.getByText("use with caution")).toBeInTheDocument();
    // The baseline row is badged by its isBaseline branch, not by the winner-only
    // verdict-status table — "baseline only" is what a SELECTED baseline would read.
    // Scoped to the badge: the row NAME also ends in "· baseline".
    expect(
      [...document.querySelectorAll(".rr-row-badge")].map((b) => b.textContent),
    ).toContain("baseline");
  });

  it("emits subview.opened when the numbers are revealed, but not when they are hidden", async () => {
    const user = userEvent.setup();
    renderBoard("beginner");
    await winnerChips();

    const toggle = screen.getByRole("button", { name: /Show the numbers/ });
    await user.click(toggle);
    await user.click(toggle);

    const numbersEvents = emit.mock.calls.filter(
      (c) => (c[1] as { subview?: string })?.subview === "model_numbers",
    );
    expect(numbersEvents).toHaveLength(1);
    expect(numbersEvents[0][1]).toMatchObject({
      subview: "model_numbers",
      model: "Random forest",
      tier: "beginner",
    });
    expect(numbersEvents[0][2]).toEqual({ stage: "run" });
  });

  it("keeps the nested toggle a sibling of the row button, never a descendant", async () => {
    renderBoard("beginner");
    await winnerChips();

    // A button inside a button is invalid HTML and breaks activation entirely.
    const row = screen.getByRole("button", { name: /Random forest/ });
    expect(row.querySelector("button")).toBeNull();
  });

  it("renders no toggle when the tier's cut leaves nothing deferred", async () => {
    // One chip only (no recall, no CV, no secondaries) — under intermediate's cut of 3
    // there is nothing to defer, so the disclosure must not appear revealing nothing.
    getCandidateModelCard.mockResolvedValue({ ...CARD, minorityClassRecall: null });
    const thin = { ...WINNER, cvVariation: null, secondaryMetrics: {} };
    renderBoard("intermediate", [thin, BASELINE]);

    await waitFor(() => expect(visibleChips().length).toBe(1));
    expect(document.querySelector(".rr-chip-disclosure")).toBeNull();
    expect(document.querySelector("#rr-chips-candidate_1")).toBeNull();
  });

  it("gives the baseline its floor verdict only — no prose, no chips, no toggle", async () => {
    const user = userEvent.setup();
    renderBoard("beginner");
    await winnerChips();

    // Opening the baseline collapses the winner (single-open accordion).
    await user.click(screen.getByRole("button", { name: /Baseline \(most-frequent\)/ }));
    await waitFor(() =>
      expect(
        screen.getByText(/This is the floor other models are compared against/),
      ).toBeInTheDocument(),
    );
    expect(chipCount()).toBe(0);
    expect(document.querySelector(".rr-chip-disclosure")).toBeNull();
    expect(document.querySelector(".rr-row-prose")).toBeNull();
  });

  it("reads an error metric's uplift as an improvement, not raw arithmetic", async () => {
    // rmse: the winner's LOWER error must still read as a positive uplift, and the
    // higher-error candidate must be badged below the floor.
    const errReport: ModelReport = {
      ...REPORT,
      primaryMetricName: "rmse",
      primaryMetricValue: 1.2,
      baselineMetricValue: 2.0,
      confusionMatrix: null,
      classDistribution: null,
    };
    getCandidateModelCard.mockResolvedValue({ ...CARD, minorityClassRecall: null });
    const winner = { ...WINNER, primaryMetricValue: 1.2 };
    const worseThanFloor = { ...RUNNER_UP, primaryMetricValue: 2.5 };
    renderBoard("intermediate", [winner, worseThanFloor, { ...BASELINE, primaryMetricValue: 2.0 }], errReport);

    await waitFor(() => expect(screen.getByText(/0\.800 above the baseline/)).toBeInTheDocument());
    expect(screen.getByText("below baseline")).toBeInTheDocument();
  });

  it("degrades without chips or prose while a row's card is still loading", async () => {
    let resolveCard: (c: ModelCard) => void = () => {};
    getCandidateModelCard.mockImplementation(
      () => new Promise<ModelCard>((res) => (resolveCard = res)),
    );
    renderBoard("beginner");

    expect(screen.getByText(/Loading this model’s numbers…/)).toBeInTheDocument();
    expect(document.querySelector(".rr-chip-disclosure")).toBeNull();

    resolveCard(CARD);
    await waitFor(() => expect(visibleChips().length + chipCount()).toBeGreaterThan(0));
  });
});
