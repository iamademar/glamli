/**
 * PredictStage tests. The `/api/predictions` module is mocked; the stage seeds a
 * completed-run store and asserts the real flow: editing the sheet row and clicking
 * Predict calls the endpoint with a plain-name input map, and the verified result plus
 * its evidence panels render. No network, no live model. (The confidence/action
 * trust-calibration prompt was removed — confidence is measured outside the app now.)
 *
 * The result and the explanation arrive in TWO beats: `submitPrediction` returns the
 * verified prediction with `explanation: null` (the LLM narrative is generated after the
 * response, so the participant never waits on it), and `getPrediction` is polled until the
 * narrative lands on the row. Both are mocked here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, screen, waitFor } from "@testing-library/react";

import type { ModelRun, PredictResult } from "@/api/types";
import { askQuestionFor, pickAskTarget } from "@/features/assistant/screenContext";
import { useWorkflowStore } from "@/store/workflowStore";
import {
  renderWithProviders,
  resetStores,
  seedChurnReal,
} from "@/test/renderWithProviders";

const submitPrediction = vi.fn();
const getPrediction = vi.fn();

vi.mock("@/api/predictions", () => ({
  submitPrediction: (...args: unknown[]) => submitPrediction(...args),
  getPrediction: (...args: unknown[]) => getPrediction(...args),
}));

const getModelRun = vi.fn();

vi.mock("@/api/modelRuns", () => ({
  getModelRun: (...args: unknown[]) => getModelRun(...args),
}));

const getDomainSpecification = vi.fn();

vi.mock("@/api/domainSpecifications", async (importActual) => {
  const actual = await importActual<typeof import("@/api/domainSpecifications")>();
  return {
    ...actual,
    getDomainSpecification: (...args: unknown[]) => getDomainSpecification(...args),
  };
});

/** A completed run with two surviving candidates + one failed one (the leaderboard the
 * "Predict with" dropdown reads from). interpretable_tree is the selected/best model. */
const RUN: ModelRun = {
  id: "modelrun_1",
  experimentPlanId: "expplan_x_v1",
  datasetId: "dataset_test_001",
  studySessionId: "session_test",
  status: "completed",
  stage: "completed",
  errorCode: null,
  errorMessage: null,
  report: {
    selectedModelId: "interpretable_tree",
    selectedModelLabel: "Interpretable Tree",
    primaryMetricName: "accuracy",
    primaryMetricValue: 0.9,
    baselineMetricValue: 0.6,
    confusionMatrix: null,
    classDistribution: null,
    residualSummary: null,
    limitations: [],
    warnings: [],
  },
  candidates: [
    {
      id: "candidate_1",
      modelId: "baseline",
      modelLabel: "Baseline",
      primaryMetricValue: 0.6,
      secondaryMetrics: {},
      rank: 2,
      isSelected: false,
      isBaseline: true,
      failed: false,
    },
    {
      id: "candidate_2",
      modelId: "interpretable_tree",
      modelLabel: "Interpretable Tree",
      primaryMetricValue: 0.9,
      secondaryMetrics: {},
      rank: 1,
      isSelected: true,
      isBaseline: false,
      failed: false,
    },
    {
      id: "candidate_3",
      modelId: "ensemble",
      modelLabel: "Ensemble",
      primaryMetricValue: null,
      secondaryMetrics: {},
      rank: null,
      isSelected: false,
      isBaseline: false,
      failed: true,
      error: "training failed",
    },
  ],
};

// The sheet's dropdown options, hint strip and real seeds all come from the dataset
// profile. Mock the fetch so the profile resolves (seedReady → true, cells seed with
// in-domain values) while keeping the real nominalValueShares helper the stage uses.
vi.mock("@/api/datasets", async (importActual) => {
  const actual = await importActual<typeof import("@/api/datasets")>();
  return {
    ...actual,
    getDatasetProfile: vi.fn().mockResolvedValue({
      id: "dataset_test_001",
      status: "ready",
      name: "customer_churn.csv",
      size: "847 KB",
      rows: 4271,
      cols: 9,
      blurb: "",
      columns: [],
      preview: [],
      classAttribute: "churned",
      error: null,
      summary: [
        { name: "contract_type", type: "nominal", nominalCounts: { "Month-to-month": 60, "Two year": 40 } },
        { name: "payment_method", type: "nominal", nominalCounts: { "Credit card": 70, "Mailed check": 30 } },
        { name: "plan_tier", type: "nominal", nominalCounts: { Standard: 50, Premium: 30, Basic: 20 } },
        { name: "customer_id", type: "nominal", nominalCounts: { "C-1041": 1 } },
        { name: "tenure_months", type: "numeric", numeric: { min: 1, max: 72, mean: 32 } },
        { name: "monthly_charges", type: "numeric", numeric: { min: 20, max: 120, mean: 79 } },
        { name: "support_tickets", type: "numeric", numeric: { min: 0, max: 9, mean: 2 } },
        { name: "avg_session_min", type: "numeric", numeric: { min: 5, max: 60, mean: 30 } },
      ],
    }),
  };
});

import {
  answerQuestion,
  confidenceQuestion,
  modelPickerQuestion,
  PredictStage,
} from "../PredictStage";

const EXPLANATION = {
  summary: "The model predicts this customer will churn.",
  whatWentWell: ["It beat the baseline."],
  limitations: ["Tested on a small sample."],
  appropriateUse: "Use as a signal, not a certainty.",
  inappropriateUse: "Do not treat as a guarantee.",
  suggestedNextAction: null,
};

/** What POST /api/predictions now returns: the verified result and its deterministic
 * evidence, and NO explanation — the narrative is a multi-second LLM call the backend
 * runs after responding, so the participant is never made to wait on it. */
const RESULT: PredictResult = {
  id: "pred_1",
  modelRunId: "modelrun_1",
  modelId: "interpretable_tree",
  predictedClass: "Yes",
  predictedValue: null,
  distribution: { Yes: 0.82, No: 0.18 },
  confidence: 0.82,
  explanation: null,
  signals: [
    {
      column: "contract_type",
      value: "Month-to-month",
      binLabel: "Month-to-month",
      direction: "toward",
      rate: 0.71,
      baseRate: 0.34,
      merit: 0.42,
    },
  ],
  flipHints: [
    {
      column: "contract_type",
      fromValue: "Month-to-month",
      toValue: "Two year",
      flipsTo: "No",
      confidence: 0.66,
    },
  ],
};

/** The same row once the detached backend task has written the narrative onto it. */
const RESULT_EXPLAINED: PredictResult = { ...RESULT, explanation: EXPLANATION };

describe("PredictStage (real flow)", () => {
  beforeEach(() => {
    resetStores();
    seedChurnReal();
    useWorkflowStore.setState({ runId: "modelrun_1" });
    submitPrediction.mockReset();
    getPrediction.mockReset();
    getPrediction.mockResolvedValue(RESULT_EXPLAINED);
    getModelRun.mockReset();
    getModelRun.mockResolvedValue(RUN);
    getDomainSpecification.mockReset();
    getDomainSpecification.mockResolvedValue(null);
  });
  afterEach(() => resetStores());

  it("calls the real endpoint and renders the verified result + explanation", async () => {
    submitPrediction.mockResolvedValue(RESULT);
    renderWithProviders(<PredictStage />, { route: "/predict" });

    // Wait for the profile to load and cells to seed before predicting.
    await waitFor(() =>
      expect(screen.getByDisplayValue("Month-to-month")).toBeInTheDocument(),
    );
    fireEvent.click(screen.getByRole("button", { name: /Predict/i }));

    await waitFor(() => expect(submitPrediction).toHaveBeenCalledTimes(1));
    // Sent with the resolved session/dataset/run and a plain-attribute-name input map,
    // seeded from the real WEKA summary (so it is non-empty and in-domain).
    const arg = submitPrediction.mock.calls[0][0];
    expect(arg.studySessionId).toBe("session_test");
    expect(arg.modelRunId).toBe("modelrun_1");
    expect(Object.keys(arg.inputs).length).toBeGreaterThan(0);
    expect(Object.keys(arg.inputs).every((k) => !k.includes(":"))).toBe(true);
    // A categorical cell seeds to its most-common real value; the target is excluded.
    expect(arg.inputs.contract_type).toBe("Month-to-month");
    expect(arg.inputs.churned).toBeUndefined();

    // The verified result renders — the predicted class as the big answer (it also
    // appears in the confidence bar's class label and the sheet's target cell, so scope
    // to the answer element), the probability, and the explanation.
    const answer = await screen.findByText("Yes", { selector: ".predict-result-answer" });
    expect(answer).toBeInTheDocument();
    expect(screen.getByText(/Model confidence: 82%/)).toBeInTheDocument();
    // The model's answer also lands in the sheet's target cell.
    expect(screen.getByText("Yes", { selector: ".predict-y-answer" })).toBeInTheDocument();

    // The result is on screen BEFORE the narrative: the participant is not made to wait on
    // the LLM. Until it lands the stage says so rather than showing an empty gap.
    expect(screen.getByText(/Writing an explanation…/)).toBeInTheDocument();

    // …and the narrative fills in when the poll picks it up off the row.
    expect(
      await screen.findByText(
        /The model predicts this customer will churn\./,
        {},
        { timeout: 5000 },
      ),
    ).toBeInTheDocument();
    // Limitations sit behind a disclosure in the result rail — expand it to see them.
    fireEvent.click(screen.getByRole("button", { name: /Limitations \(1\)/i }));
    expect(screen.getByText("Tested on a small sample.")).toBeInTheDocument();
  });

  it("shows no result card until a prediction has been made", async () => {
    submitPrediction.mockResolvedValue(RESULT);
    const { container } = renderWithProviders(<PredictStage />, { route: "/predict" });

    await waitFor(() => expect(screen.getByDisplayValue("Month-to-month")).toBeInTheDocument());
    // Nothing holds space for an answer that doesn't exist yet.
    expect(container.querySelector(".predict-result-card")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Predict/i }));
    await screen.findByText("Yes", { selector: ".predict-result-answer" });

    // …and it arrives as the last row of the stack, after the sheet.
    const card = container.querySelector(".predict-result-card");
    expect(card).not.toBeNull();
    const stack = container.querySelector(".predict-stack");
    expect(stack?.lastElementChild).toBe(card);
  });

  it("renders the signal and flip-hint panels from the response", async () => {
    submitPrediction.mockResolvedValue(RESULT);
    renderWithProviders(<PredictStage />, { route: "/predict" });

    await waitFor(() => expect(screen.getByDisplayValue("Month-to-month")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /Predict/i }));
    await screen.findByText("Yes", { selector: ".predict-result-answer" });

    // The signal is phrased as a statement about the training data — the in-bin rate
    // against the overall rate — and never as a causal claim.
    expect(screen.getByText(/What pushed it this way/i)).toBeInTheDocument();
    expect(
      screen.getByText(/rows with Month-to-month were Yes 71% of the time/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/more often than the 34% overall/i)).toBeInTheDocument();

    // The flip hint is WEKA-verified, so it is stated flatly.
    expect(screen.getByText(/Curious what would change it\?/i)).toBeInTheDocument();
    expect(screen.getByText(/turns this into/i)).toBeInTheDocument();
  });

  it("omits both evidence panels when the run produced none", async () => {
    // An older run with no feature_attention to derive from: the panels are absent,
    // not empty-but-present.
    submitPrediction.mockResolvedValue({ ...RESULT, signals: [], flipHints: [] });
    renderWithProviders(<PredictStage />, { route: "/predict" });

    await waitFor(() => expect(screen.getByDisplayValue("Month-to-month")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /Predict/i }));
    await screen.findByText("Yes", { selector: ".predict-result-answer" });

    expect(screen.queryByText(/What pushed it this way/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Curious what would change it\?/i)).not.toBeInTheDocument();
  });

  it("marks the answer stale once a cell changes after predicting", async () => {
    submitPrediction.mockResolvedValue(RESULT);
    renderWithProviders(<PredictStage />, { route: "/predict" });

    await waitFor(() => expect(screen.getByDisplayValue("Month-to-month")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /Predict/i }));
    await screen.findByText("Yes", { selector: ".predict-result-answer" });

    // Fresh answer: no warning, and the target cell reads as current.
    expect(screen.queryByText(/changed a cell since this answer/i)).not.toBeInTheDocument();
    expect(document.querySelector(".predict-y-answer.is-stale")).toBeNull();

    fireEvent.change(screen.getByLabelText("contract_type"), {
      target: { value: "Two year" },
    });

    // The answer on screen no longer describes the row, and the page says so rather
    // than leaving a stale value looking authoritative.
    expect(screen.getByText(/changed a cell since this answer/i)).toBeInTheDocument();
    expect(document.querySelector(".predict-y-answer.is-stale")).not.toBeNull();
  });

  it("renders one dropdown option per non-failed candidate, defaulting to the selected model", async () => {
    renderWithProviders(<PredictStage />, { route: "/predict" });

    const select = await screen.findByLabelText<HTMLSelectElement>("Predict with");
    const options = Array.from(select.options).map((o) => o.value);
    expect(options).toEqual(["interpretable_tree", "baseline"]); // ranked; failed "ensemble" omitted
    expect(select.value).toBe("interpretable_tree"); // the run's selected/best model
  });

  it("sends the selected modelId and clears the prior result when the model is switched", async () => {
    submitPrediction.mockResolvedValue(RESULT);
    renderWithProviders(<PredictStage />, { route: "/predict" });

    await waitFor(() => expect(screen.getByDisplayValue("Month-to-month")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /Predict/i }));
    await screen.findByText("Yes", { selector: ".predict-result-answer" });
    expect(submitPrediction.mock.calls[0][0].modelId).toBe("interpretable_tree");

    const select = await screen.findByLabelText<HTMLSelectElement>("Predict with");
    fireEvent.change(select, { target: { value: "baseline" } });

    // Switching clears the previous result — back to the empty state.
    expect(screen.queryByText("Yes", { selector: ".predict-result-answer" })).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Predict/i }));
    await waitFor(() => expect(submitPrediction).toHaveBeenCalledTimes(2));
    expect(submitPrediction.mock.calls[1][0].modelId).toBe("baseline");
  });

  it("omits the dropdown and defaults modelId to null when the run has no candidates yet", async () => {
    getModelRun.mockResolvedValue({ ...RUN, candidates: [] });
    submitPrediction.mockResolvedValue(RESULT);
    renderWithProviders(<PredictStage />, { route: "/predict" });

    await waitFor(() => expect(screen.getByDisplayValue("Month-to-month")).toBeInTheDocument());
    expect(screen.queryByLabelText("Predict with")).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: /Predict/i }));
    await waitFor(() => expect(submitPrediction).toHaveBeenCalledTimes(1));
    expect(submitPrediction.mock.calls[0][0].modelId).toBeNull();
  });

  it("flags a leaking column in the sheet header", async () => {
    getDomainSpecification.mockResolvedValue({
      datasetId: "dataset_test_001",
      version: 1,
      taskType: "classification",
      targetColumn: "churned",
      excludedColumns: [],
      excludedReasons: [],
      possibleLeakageColumns: ["support_tickets"],
      possibleLeakageReasons: [
        {
          column: "support_tickets",
          grounded: null,
          groundedSource: null,
          theorized: "Tickets are logged after the churn decision is effectively made.",
        },
      ],
      assumptions: [],
      businessGoal: null,
      columns: [],
      successPriority: null,
      costlyFalsePositive: null,
      costlyFalseNegative: null,
    });
    renderWithProviders(<PredictStage />, { route: "/predict" });

    // The caution is surfaced on the column itself, at the moment it is being filled in.
    await waitFor(() =>
      expect(
        screen.getByLabelText("support_tickets — possible target leakage"),
      ).toBeInTheDocument(),
    );
  });

  // --- the model picker is a control you can ask about -------------------------------
  //
  // The field declares its question via data-ask-question. That declaration is its ONLY
  // route into point-and-ask: `.xp-cfg-field` matches nothing in ASK_TARGET_SELECTOR and
  // the field has no `.card` ancestor, so before this a click resolved to null and the
  // picker sat inert while armed. Unlike the sheet above it, the field carries no
  // data-no-chat-context — the options are model metadata, not participant values.

  /** The picker field, once the async run has resolved and candidates exist. */
  async function field(): Promise<HTMLElement> {
    await screen.findByLabelText("Predict with");
    return document.querySelector<HTMLElement>(".predict-model-field")!;
  }

  // --- the confidence block is one thing you can ask about ---------------------------
  //
  // The confidence figure and its bar are siblings inside the result card, so every click
  // in them used to resolve to the whole `.predict-result-card` — one question covering
  // the answer, the confidence, the class split and the evidence panels at once. A
  // declaring wrapper makes the confidence its own target.

  it("declares a question about the confidence, naming the classes", async () => {
    submitPrediction.mockResolvedValue(RESULT);
    renderWithProviders(<PredictStage />, { route: "/predict" });

    await waitFor(() => expect(screen.getByDisplayValue("Month-to-month")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /Predict/i }));
    await screen.findByText("Yes", { selector: ".predict-result-answer" });

    // Compare against the builder rather than restating the copy, so the two can't drift.
    expect(
      document.querySelector(".predict-conf-block")?.getAttribute("data-ask-question"),
    ).toBe(confidenceQuestion("churned", ["Yes", 0.82], ["No", 0.18]));
  });

  it("asks about the confidence instead of the whole result card", async () => {
    // The regression this wrapper exists for, asserted at the boundary: before it, a click
    // on the bar resolved to `.predict-result-card` and scraped the answer line and the
    // evidence panels along with it.
    submitPrediction.mockResolvedValue(RESULT);
    const { container } = renderWithProviders(<PredictStage />, { route: "/predict" });

    await waitFor(() => expect(screen.getByDisplayValue("Month-to-month")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /Predict/i }));
    await screen.findByText("Yes", { selector: ".predict-result-answer" });

    const block = container.querySelector<HTMLElement>(".predict-conf-block")!;
    // The deepest node in the bar, to exercise the whole ancestor walk.
    const target = pickAskTarget(container.querySelector(".progress-fill"));
    expect(target).toBe(block);
    expect(target).not.toBe(container.querySelector(".predict-result-card"));

    const question = askQuestionFor(target!, "Predict");
    expect(question).toBe(confidenceQuestion("churned", ["Yes", 0.82], ["No", 0.18]));
    // Returned verbatim — no quoting wrapper, and none of the sibling text the card-level
    // scrape used to pull in.
    expect(question).not.toMatch(/What does "/);
    expect(question).not.toContain("What pushed it this way");
    expect(question).not.toContain("churned = ");
  });

  it("makes the answer line its own target, separate from the confidence", async () => {
    // Two different questions, so two different targets. The confidence wrapper stops
    // above the answer line, and the answer line declares its own question — without that
    // it matched nothing and fell through to the whole `.predict-result-card`, scraping
    // the confidence and the evidence panels along with the answer.
    submitPrediction.mockResolvedValue(RESULT);
    const { container } = renderWithProviders(<PredictStage />, { route: "/predict" });

    await waitFor(() => expect(screen.getByDisplayValue("Month-to-month")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /Predict/i }));
    await screen.findByText("Yes", { selector: ".predict-result-answer" });

    const line = container.querySelector<HTMLElement>(".predict-result-value")!;
    expect(line.closest(".predict-conf-block")).toBeNull();

    // Clicking the answer resolves to the line, not the card around it.
    const target = pickAskTarget(container.querySelector(".predict-result-answer"));
    expect(target).toBe(line);
    expect(target).not.toBe(container.querySelector(".predict-result-card"));

    const question = askQuestionFor(target!, "Predict");
    expect(question).toBe(answerQuestion("churned", "Yes"));
    // None of the surrounding card came with it.
    expect(question).not.toMatch(/What does "/);
    expect(question).not.toContain("Model confidence");
    expect(question).not.toContain("What pushed it this way");
    expect(question).not.toContain("contract_type");
    // …and it is a different question from the confidence block's.
    expect(question).not.toBe(
      container.querySelector(".predict-conf-block")?.getAttribute("data-ask-question"),
    );
  });

  it("declares a question when there is a confidence but no class distribution", async () => {
    // A regression result: the bar is absent, the confidence line is not. The wrapper must
    // still render, or the block silently stops being askable.
    submitPrediction.mockResolvedValue({
      ...RESULT,
      predictedClass: null,
      predictedValue: 42.5,
      distribution: null,
    });
    const { container } = renderWithProviders(<PredictStage />, { route: "/predict" });

    await waitFor(() => expect(screen.getByDisplayValue("Month-to-month")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: /Predict/i }));
    await screen.findByText("42.5", { selector: ".predict-result-answer" });

    const block = container.querySelector(".predict-conf-block");
    expect(block).not.toBeNull();
    expect(container.querySelector(".predict-conf")).toBeNull();
    expect(block?.getAttribute("data-ask-question")).toBe(
      confidenceQuestion("churned", undefined, undefined),
    );
  });

  it("declares a question naming the selected model", async () => {
    renderWithProviders(<PredictStage />, { route: "/predict" });

    // Compare against the builder rather than restating the copy, so the two can't drift.
    expect((await field()).getAttribute("data-ask-question")).toBe(
      modelPickerQuestion("Interpretable Tree"),
    );
  });

  it("re-declares when the participant switches model", async () => {
    renderWithProviders(<PredictStage />, { route: "/predict" });
    const select = await screen.findByLabelText<HTMLSelectElement>("Predict with");

    fireEvent.change(select, { target: { value: "baseline" } });

    await waitFor(async () =>
      expect((await field()).getAttribute("data-ask-question")).toBe(
        modelPickerQuestion("Baseline"),
      ),
    );
  });

  it("asks about the choice instead of resolving to nothing", async () => {
    // The regression this feature exists for, asserted at the boundary: before the
    // declaration, pickAskTarget on the <select> returned null — no outline, no question,
    // a click that did nothing at all while armed.
    renderWithProviders(<PredictStage />, { route: "/predict" });
    const select = await screen.findByLabelText<HTMLSelectElement>("Predict with");

    const target = pickAskTarget(select);
    expect(target).toBe(await field());

    const question = askQuestionFor(target!, "Predict");
    expect(question).toBe(modelPickerQuestion("Interpretable Tree"));
    // A declared question is returned verbatim — no `What does "…" mean?` wrapper, no
    // stage locator, and none of the option text the scrape path would have pasted in.
    // (Matched as a quoting template, not on "What does": the copy itself opens with
    // "What does changing this model…".)
    expect(question).not.toMatch(/What does "/);
    expect(question).not.toContain("mean?");
    expect(question).not.toContain("Predict screen");
    expect(question).not.toContain("· baseline");
    expect(question).not.toContain("0.900");
  });
});
