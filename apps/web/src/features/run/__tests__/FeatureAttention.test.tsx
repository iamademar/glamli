/**
 * FeatureAttention — the §05 "what the model paid attention to" card. Locks: binary
 * per-bin focus-class rates, the multiclass class picker re-rendering rates for the
 * selected class, the regression deviation variant (% of the spread + mean/IQR), and the
 * bin → example-rows modal (lazy fetch + outcome-column chipping).
 */
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { MlExpertise } from "@/api/auth";
import type { FeatureAttention as FeatureAttentionData, ParsedFile } from "@/api/types";
import { useWorkflowStore } from "@/store/workflowStore";

const getAttentionRows = vi.fn();
vi.mock("@/api/attentionRows", () => ({
  getAttentionRows: (...args: unknown[]) => getAttentionRows(...args),
}));

const emit = vi.fn();
vi.mock("@/lib/telemetryClient", () => ({
  emit: (...args: unknown[]) => emit(...args),
}));

import { FeatureAttention } from "../FeatureAttention";

const BINARY: FeatureAttentionData = {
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
          label: "Under 2 min",
          kind: "numeric",
          lo: 0,
          hi: 120,
          count: 800,
          rates: { no: 0.95, yes: 0.05 },
        },
        {
          label: "Over 4 min",
          kind: "numeric",
          lo: 240,
          hi: 600,
          count: 400,
          rates: { no: 0.72, yes: 0.28 },
        },
      ],
    },
  ],
};

// A binary run whose first feature has one tiny bin (3 rows < the 30-row floor → low-N)
// and one large one (300 rows, normal), for the gray/dimmed low-N treatment + footer key.
const LOW_N: FeatureAttentionData = {
  taskType: "classification",
  classLabels: ["no", "yes"],
  focusClass: "yes",
  baseRates: { no: 0.88, yes: 0.12 },
  features: [
    {
      attribute: "poutcome",
      index: 0,
      merit: 0.042,
      bins: [
        {
          label: "success",
          kind: "nominal",
          value: "success",
          count: 3,
          rates: { no: 0.36, yes: 0.64 },
        },
        {
          label: "unknown",
          kind: "nominal",
          value: "unknown",
          count: 300,
          rates: { no: 0.91, yes: 0.09 },
        },
      ],
    },
  ],
};

const MULTICLASS: FeatureAttentionData = {
  taskType: "classification",
  classLabels: ["churn", "downgrade", "renew"],
  focusClass: "churn",
  baseRates: { churn: 0.15, downgrade: 0.24, renew: 0.61 },
  features: [
    {
      attribute: "support_calls",
      index: 1,
      merit: 0.121,
      bins: [
        {
          label: "0 calls",
          kind: "nominal",
          value: "0",
          count: 100,
          rates: { churn: 0.06, downgrade: 0.19, renew: 0.75 },
        },
      ],
    },
  ],
};

const REGRESSION: FeatureAttentionData = {
  taskType: "regression",
  targetMean: 1480,
  features: [
    {
      attribute: "floor_area",
      index: 0,
      spreadShare: 0.38,
      bins: [
        {
          label: "Over 80 m2",
          kind: "numeric",
          lo: 80,
          hi: 120,
          count: 30,
          targetMean: 2000,
          targetIqr: [1700, 2400],
        },
      ],
    },
  ],
};

function renderAttention(
  attention: FeatureAttentionData,
  tier: MlExpertise = "beginner",
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <FeatureAttention runId="run_1" attention={attention} tier={tier} />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  getAttentionRows.mockReset();
  emit.mockReset();
  // No documented columns by default → no description line (the common run-page case).
  useWorkflowStore.setState({ files: [], assumptions: {} });
});

/** A parsed file with the given columns, so the schema flattens to `${id}:${col}` keys. */
function fileWithColumns(id: string, names: string[]): ParsedFile {
  return {
    id,
    name: "calls.csv",
    size: "1 KB",
    rows: 10,
    cols: names.length,
    blurb: "",
    columns: names.map((name) => ({ name, type: "numeric" as const })),
    preview: [],
    status: "parsed",
  };
}

/** A one-column parsed file, so the schema flattens to a `${id}:duration` key. */
function fileWithDuration(id: string): ParsedFile {
  return fileWithColumns(id, ["duration"]);
}

describe("FeatureAttention", () => {
  it("shows the focus-class rate per bin for a binary run", () => {
    renderAttention(BINARY);
    // The first feature opens by default; its bins show the "yes" (focus) rate.
    expect(screen.getByText(/^5% say “yes”/)).toBeInTheDocument();
    expect(screen.getByText(/^28% say “yes”/)).toBeInTheDocument();
    // The score reads the merit, not a rate (inside the ScoreHelp button).
    expect(screen.getByText("0.104")).toBeInTheDocument();
    // No class picker for a binary run.
    expect(screen.queryByText("Show rates for")).not.toBeInTheDocument();
  });

  it("names the strongest range and its rate in the direction sentence", () => {
    renderAttention(BINARY);
    // Strongest bin for "yes" is "Over 4 min" at 28% (no baseline clause).
    expect(
      screen.getByText(
        /is “Over 4 min” are the most likely to be “yes” \(28%\)/,
      ),
    ).toBeInTheDocument();
  });

  it("names the highest-average range for a regression run", () => {
    renderAttention(REGRESSION);
    // The single bin "Over 80 m2" has mean 2,000 vs the overall 1,480 → the highest.
    expect(
      screen.getByText(
        /is “Over 80 m2” have the highest average \(about 2,000\)/,
      ),
    ).toBeInTheDocument();
  });

  it("switches the shown rates when the multiclass class picker changes", async () => {
    const user = userEvent.setup();
    renderAttention(MULTICLASS);
    // Default focus class is "churn" → the single bin shows churn's 6%.
    expect(screen.getByText(/^6% say “churn”/)).toBeInTheDocument();
    // Switch to "renew" → the same bin now shows renew's 75%.
    await user.click(screen.getByRole("button", { name: "renew" }));
    expect(screen.getByText(/^75% say “renew”/)).toBeInTheDocument();
    expect(screen.queryByText(/^6% say/)).not.toBeInTheDocument();
  });

  it("renders regression deviation values and the % of spread", () => {
    const { container } = renderAttention(REGRESSION);
    // The score shows the variance share as a percentage, not a merit.
    expect(screen.getByText("38%")).toBeInTheDocument();
    // The bin value shows its mean and the signed deviation from the overall mean
    // (2000 − 1480). Scoped to the bin cell — "2,000" also appears in the direction sentence.
    const binValue = container.querySelector(".rr-att-bin-value");
    expect(binValue?.textContent).toMatch(/2,000/);
    expect(binValue?.textContent).toMatch(/\+520/);
  });

  it("opens the example-rows modal and chips the outcome column", async () => {
    const user = userEvent.setup();
    getAttentionRows.mockResolvedValue({
      attribute: "duration",
      classAttribute: "y",
      matched: 2,
      sampled: 2,
      rows: [
        { duration: 300, y: "yes" },
        { duration: 280, y: "no" },
      ],
    });
    renderAttention(BINARY);

    await user.click(screen.getByRole("button", { name: /Over 4 min/ }));

    const dialog = await screen.findByRole("dialog");
    // Lazy fetch fired with the tapped bin's numeric predicate.
    expect(getAttentionRows).toHaveBeenCalledWith("run_1", {
      attribute: "duration",
      lo: 240,
      hi: 600,
      value: null,
    });
    // Rows render, and the outcome column value is chipped.
    await waitFor(() => expect(within(dialog).getByText("yes")).toBeInTheDocument());
    expect(within(dialog).getByText("no")).toBeInTheDocument();
    // A telemetry event was emitted for the bin open.
    expect(emit).toHaveBeenCalledWith(
      "subview.opened",
      expect.objectContaining({ subview: "attention_bin", column: "duration" }),
      expect.anything(),
    );
  });

  it("renders the tier- and task-aware header row", () => {
    // Beginner reads the same plain label for both tasks.
    const { unmount } = renderAttention(BINARY, "beginner");
    expect(screen.getByText("Column")).toBeInTheDocument();
    expect(screen.getByText("How strongly it signals the outcome")).toBeInTheDocument();
    unmount();

    renderAttention(REGRESSION, "beginner");
    expect(
      screen.getByText("How strongly it signals the outcome"),
    ).toBeInTheDocument();
  });

  it("names the underlying statistic in the advanced header per task", () => {
    const { unmount } = renderAttention(BINARY, "advanced");
    expect(screen.getByText("Information gain")).toBeInTheDocument();
    unmount();

    renderAttention(REGRESSION, "advanced");
    expect(screen.getByText("Variance explained")).toBeInTheDocument();
  });

  it("shows a signal band and fills the cells to the rank level", () => {
    const { container } = renderAttention(BINARY);
    // The only feature is the run's strongest → level 4 → all four cells filled, "Strong".
    expect(screen.getByText("Strong signal")).toBeInTheDocument();
    const cells = container.querySelectorAll(".rr-att-cell");
    expect(cells).toHaveLength(4);
    expect(container.querySelectorAll(".rr-att-cell.on")).toHaveLength(4);
  });

  it("renders each bin's row count as a sub-line", () => {
    renderAttention(BINARY);
    // The two bins carry counts 800 and 400 (BINARY fixture; both above the low-N floor).
    expect(screen.getByText("800 rows")).toBeInTheDocument();
    expect(screen.getByText("400 rows")).toBeInTheDocument();
  });

  it("fills each classification bar to the raw rate (no scaling, no baseline tick)", () => {
    const { container } = renderAttention(BINARY);
    const fills = container.querySelectorAll(".rr-att-bin-fill");
    // "Over 4 min" is yes 0.28 → the fill is exactly 28% wide (absolute, not scaled).
    const widths = Array.from(fills).map((f) => (f as HTMLElement).style.width);
    expect(widths).toContain("28%");
    expect(widths).toContain("5%");
    // The old baseline tick is gone.
    expect(container.querySelector(".rr-att-baseline-tick")).toBeNull();
  });

  it("shows the participant's own column description under the name", () => {
    useWorkflowStore.setState({
      files: [fileWithDuration("f_1")],
      assumptions: { "f_1:duration": ["how long the call lasted, in seconds"] },
    });
    renderAttention(BINARY);
    // Its own column, headed "Description", beside the name.
    expect(screen.getByText("Description")).toBeInTheDocument();
    expect(
      screen.getByText("how long the call lasted, in seconds"),
    ).toBeInTheDocument();
  });

  it("leaves the description cell empty when the column has no note", () => {
    // Default beforeEach state: empty store → the cell holds no text (grid stays aligned).
    renderAttention(BINARY);
    expect(document.querySelector(".rr-att-desc")?.textContent).toBe("");
  });

  it("styles dataset column-name mentions in the description as mono, matching /domain", () => {
    useWorkflowStore.setState({
      files: [fileWithColumns("f_1", ["duration", "contact"])],
      assumptions: {
        "f_1:duration": ["The duration column is the last contact length"],
      },
    });
    renderAttention(BINARY);

    const cell = document.querySelector(".rr-att-desc") as HTMLElement;
    // Both dataset columns mentioned in the note are wrapped in <strong class="mono">.
    const strongs = Array.from(cell.querySelectorAll("strong.mono")).map(
      (s) => s.textContent,
    );
    expect(strongs).toEqual(["duration", "contact"]);
    // The surrounding prose is preserved.
    expect(cell.textContent).toBe("The duration column is the last contact length");
  });

  it("reveals the full description on hover only when it is truncated", async () => {
    const user = userEvent.setup();
    const NOTE = "how long the call lasted with the client, measured in seconds";
    useWorkflowStore.setState({
      files: [fileWithDuration("f_1")],
      assumptions: { "f_1:duration": [NOTE] },
    });
    renderAttention(BINARY);

    const desc = document.querySelector(".rr-att-desc") as HTMLElement;
    // JSDOM reports 0 for both, so force a "clipped" measurement.
    Object.defineProperty(desc, "scrollWidth", { configurable: true, value: 500 });
    Object.defineProperty(desc, "clientWidth", { configurable: true, value: 120 });

    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
    await user.hover(desc);
    expect(screen.getByRole("tooltip")).toHaveTextContent(NOTE);

    await user.unhover(desc);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("shows no description tooltip when the text is not truncated", async () => {
    const user = userEvent.setup();
    useWorkflowStore.setState({
      files: [fileWithDuration("f_1")],
      assumptions: { "f_1:duration": ["short note"] },
    });
    renderAttention(BINARY);

    const desc = document.querySelector(".rr-att-desc") as HTMLElement;
    // Not clipped: scrollWidth === clientWidth.
    Object.defineProperty(desc, "scrollWidth", { configurable: true, value: 100 });
    Object.defineProperty(desc, "clientWidth", { configurable: true, value: 100 });

    await user.hover(desc);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("marks a low-N bin gray + 'only N rows' and shows the footer key", () => {
    const { container } = renderAttention(LOW_N);
    // The 3-row bin is low-N; the 300-row bin is not.
    expect(container.querySelectorAll(".rr-att-bin.low-n")).toHaveLength(1);
    expect(screen.getByText("only 3 rows")).toBeInTheDocument();
    expect(screen.getByText("300 rows")).toBeInTheDocument();
    // The footer explainer + the "too few rows to trust" key.
    expect(
      screen.getByText(/The bar shows the percentage of rows in each range that are “yes”\./),
    ).toBeInTheDocument();
    expect(screen.getByText(/too few rows to trust/)).toBeInTheDocument();
  });

  it("shows no low-N key when every bin has enough rows", () => {
    renderAttention(BINARY);
    expect(document.querySelector(".rr-att-bin.low-n")).toBeNull();
    expect(screen.queryByText(/too few rows to trust/)).not.toBeInTheDocument();
    expect(screen.queryByText(/^only /)).not.toBeInTheDocument();
  });

  it("reveals the score explanation on hover, names the run's classes, and hides on unhover", async () => {
    const user = userEvent.setup();
    renderAttention(BINARY, "beginner");

    const scoreBtn = screen.getByRole("button", {
      name: /How the score for duration is calculated/,
    });
    // No tooltip until hovered/focused.
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();

    await user.hover(scoreBtn);
    const pop = screen.getByRole("tooltip");
    // Beginner classification substitutes the run's two class labels for yes/no.
    expect(pop).toHaveTextContent(/“no” and “yes” rows/);
    // Telemetry fired for the open with the new subview value.
    expect(emit).toHaveBeenCalledWith(
      "subview.opened",
      expect.objectContaining({ subview: "attention_score_help", column: "duration" }),
      expect.anything(),
    );

    await user.unhover(scoreBtn);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("shows the advanced regression explanation on hover", async () => {
    const user = userEvent.setup();
    renderAttention(REGRESSION, "advanced");

    await user.hover(
      screen.getByRole("button", { name: /How the score for floor_area is calculated/ }),
    );
    expect(screen.getByRole("tooltip")).toHaveTextContent(/Between-group sum of squares/);
  });

  it("hovering the score does not toggle the row's expanded state", async () => {
    const user = userEvent.setup();
    renderAttention(BINARY, "beginner");

    // The first (and only) row opens by default.
    const expandBtn = screen.getByRole("button", { name: /Collapse duration/ });
    expect(expandBtn).toHaveAttribute("aria-expanded", "true");

    await user.hover(
      screen.getByRole("button", { name: /How the score for duration is calculated/ }),
    );
    // Tooltip is shown, but the row's expand state is unchanged.
    expect(screen.getByRole("tooltip")).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Collapse duration/ }),
    ).toHaveAttribute("aria-expanded", "true");
  });
});
