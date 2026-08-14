/**
 * PredictPreview — the live Domain-stage "what this choice means" block.
 * Covers: classification goal + example row, regression range subline, task/target
 * mismatch + switch, clustering (no target, discovered-group), and graceful
 * degradation when the dataset profile has no summary (mock fixtures).
 */
import { describe, expect, it, vi, beforeEach } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { DatasetProfile } from "@/api/datasets";
import type { ParsedFile } from "@/api/types";
import { renderWithProviders } from "@/test/renderWithProviders";

import { exampleQuestion, PredictPreview, type FlatCol } from "../PredictPreview";

// The worked example animates (inputs appear → loader dots → the answer lands). These
// tests assert the CONTENT, not the choreography, so they run in the reduced-motion path
// where useExampleCycle renders the finished row immediately and schedules no timers.
// The loop itself is covered deterministically in useExampleCycle.test.ts.
Object.defineProperty(window, "matchMedia", {
  writable: true,
  configurable: true,
  value: (query: string) => ({
    matches: query.includes("prefers-reduced-motion"),
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }),
});

// The profile fetch is the only external dependency; each test sets its resolved value.
const getDatasetProfile = vi.fn<() => Promise<DatasetProfile>>();
vi.mock("@/api/datasets", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/datasets")>();
  return {
    ...actual,
    getDatasetProfile: (): Promise<DatasetProfile> => getDatasetProfile(),
  };
});

const FILE: ParsedFile = {
  id: "file1",
  name: "bank-full.csv",
  size: "4 MB",
  rows: 45211,
  cols: 4,
  blurb: "",
  status: "parsed",
  datasetId: "dataset_test_001",
  columns: [
    { name: "age", type: "numeric", wekaType: "numeric" },
    { name: "job", type: "categorical", wekaType: "nominal", values: ["admin", "technician"] },
    { name: "balance", type: "numeric", wekaType: "numeric" },
    { name: "y", type: "categorical", wekaType: "nominal", values: ["yes", "no"] },
  ],
  preview: [[41, "teacher", 1204, "no"]],
};

const FLAT: FlatCol[] = FILE.columns.map((c) => ({
  name: c.name,
  type: c.type,
  wekaType: c.wekaType,
  key: `file1:${c.name}`,
}));

function profileWithSummary(): DatasetProfile {
  return {
    id: "dataset_test_001",
    status: "ready",
    name: "bank-full.csv",
    size: "4 MB",
    rows: 45211,
    cols: 4,
    blurb: "",
    columns: FILE.columns,
    preview: FILE.preview,
    classAttribute: "y",
    summary: [
      { name: "age", type: "numeric", numeric: { min: 18, max: 95 } },
      { name: "balance", type: "numeric", numeric: { min: -8019, max: 102127 } },
      { name: "y", type: "nominal", distinct: 2, nominalCounts: { no: 39922, yes: 5289 } },
    ],
    error: null,
  };
}

function renderPreview(
  props: Partial<React.ComponentProps<typeof PredictPreview>> = {},
) {
  const onSwitchTask = vi.fn();
  const utils = renderWithProviders(
    <PredictPreview
      taskType="classification"
      targetCol="file1:y"
      targetName="y"
      visibleCols={FLAT.filter((c) => c.wekaType === "nominal")}
      inputCols={FLAT.filter((c) => c.key !== "file1:y")}
      realFile={FILE}
      datasetId="dataset_test_001"
      mlExpertise="intermediate"
      onSwitchTask={onSwitchTask}
      {...props}
    />,
  );
  return { ...utils, onSwitchTask };
}

beforeEach(() => {
  getDatasetProfile.mockReset();
  getDatasetProfile.mockResolvedValue(profileWithSummary());
});

describe("PredictPreview", () => {
  it("classification: one merged paragraph with the goal, inline values and row count", async () => {
    renderPreview();
    // The goal, the value list, and the row count are now ONE coherent paragraph
    // (intermediate tier), not a goal sentence + a separate subline.
    expect(screen.getByText(/to predict/i)).toBeInTheDocument();
    // Values appear once, inline, ordered most-common-first (no 39,922 before yes 5,289).
    await waitFor(() => expect(screen.getByText(/either/i)).toBeInTheDocument());
    // Scoped to the paragraph: the filled example cell now also contains "no" (the
    // sampled row's answer), so an unscoped getByText would match twice. The paragraph
    // still lists BOTH options — only the cell narrowed to one.
    const goalPara = document.querySelector(".dom-preview-goal-text") as HTMLElement;
    expect(within(goalPara).getByText("no")).toBeInTheDocument();
    expect(within(goalPara).getByText("yes")).toBeInTheDocument();
    // Row-count provenance folded into the same sentence.
    expect(screen.getByText(/learned from 45,211 rows/i)).toBeInTheDocument();
    // The old separate subline is gone.
    expect(screen.queryByText(/Choosing either/i)).not.toBeInTheDocument();
    expect(document.querySelector(".dom-preview-goal-sub")).toBeNull();
    // The example is ONE animated table now (was two: a blank row and a filled one),
    // so only the settled state is asserted — here the filled target cell.
    // The filled cell shows ONE answer — the sampled row's own value (the fixture row
    // is [41, "teacher", 1204, "no"], so y = "no") — never the "no or yes" value list.
    await waitFor(() =>
      expect(document.querySelector(".dom-preview-cell-filled")?.textContent).toBe("no"),
    );
    // The explanation is no longer visible copy (the badge + animation carry it), but
    // it remains the container's accessible name.
    expect(document.querySelector(".dom-example")?.getAttribute("aria-label")).toMatch(
      /fills in the blank/i,
    );
    // It is framed as an illustration, not something to fill in.
    expect(document.querySelector(".dom-example-badge")?.textContent).toContain("Example");
    expect(document.querySelectorAll(".dom-example-table")).toHaveLength(1);
  });

  it("classification: the filled cell shows ONE answer, never the category list", async () => {
    // A `job`-like target with many categories. A prediction produces one answer, so
    // the cell must show a single value — the goal paragraph is what lists the options.
    getDatasetProfile.mockResolvedValue({
      ...profileWithSummary(),
      summary: [
        {
          name: "job",
          type: "nominal",
          distinct: 12,
          nominalCounts: {
            "blue-collar": 9732,
            management: 9458,
            technician: 7597,
            admin: 5171,
            services: 4154,
            retired: 2264,
          },
        },
      ],
    });
    renderPreview({
      targetCol: "file1:job",
      targetName: "job",
      // job is nominal, so it's valid under classification (no mismatch).
      visibleCols: FLAT.filter((c) => c.wekaType === "nominal"),
      inputCols: FLAT.filter((c) => c.key !== "file1:job"),
    });
    // The sampled row's job is "teacher" (fixture row [41, "teacher", 1204, "no"]), so
    // that is the answer shown — a single value, with no "or"-joined list.
    await waitFor(() => {
      const cell = document.querySelector(".dom-preview-cell-filled");
      expect(cell?.textContent).toBe("teacher");
    });
    const cellText = document.querySelector(".dom-preview-cell-filled")?.textContent ?? "";
    expect(cellText).not.toContain(" or ");
    expect(cellText).not.toContain("…");

    // The two surfaces answer different questions and stay decoupled: the paragraph
    // still describes the SPACE of answers ("either …"), while the cell shows the one
    // answer this row got.
    const goal = document.querySelector(".dom-preview-goal-text");
    expect(goal?.textContent).toMatch(/either/i);
    expect(goal?.textContent).not.toBe(cellText);
  });

  it("value list is a clickable button that opens a modal listing ALL values", async () => {
    // `job` has 6 categories in the summary; only 4 show inline, so the modal must
    // reveal the hidden ones (services, retired) too.
    getDatasetProfile.mockResolvedValue({
      ...profileWithSummary(),
      summary: [
        {
          name: "job",
          type: "nominal",
          distinct: 6,
          nominalCounts: {
            "blue-collar": 9732,
            management: 9458,
            technician: 7597,
            admin: 5171,
            services: 4154,
            retired: 2264,
          },
        },
      ],
    });
    renderPreview({
      targetCol: "file1:job",
      targetName: "job",
      visibleCols: FLAT.filter((c) => c.wekaType === "nominal"),
      inputCols: FLAT.filter((c) => c.key !== "file1:job"),
    });

    // The value list is a button once the profile resolves.
    const btn = await screen.findByRole("button", { name: /one of/i });
    expect(btn).toHaveClass("dom-preview-values-btn");
    // No modal yet.
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await userEvent.click(btn);

    const dialog = screen.getByRole("dialog");
    expect(dialog).toBeInTheDocument();
    // Intro copy (intermediate): confirms the count and explains the bars.
    expect(within(dialog).getByText(/one of these 6 categories/i)).toBeInTheDocument();
    expect(within(dialog).getByText(/share of the 45,211 rows/i)).toBeInTheDocument();
    // Every category appears, including the two hidden from the inline list.
    for (const v of ["blue-collar", "management", "technician", "admin", "services", "retired"]) {
      expect(within(dialog).getByText(v)).toBeInTheDocument();
    }
    // Closing via the × button hides it.
    await userEvent.click(within(dialog).getByRole("button", { name: /close/i }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("binary target's value list is also clickable and its modal lists yes and no", async () => {
    renderPreview(); // default: y target, nominalCounts {no, yes}
    const btn = await screen.findByRole("button", { name: /either/i });
    await userEvent.click(btn);
    const dialog = screen.getByRole("dialog");
    expect(within(dialog).getByText("yes")).toBeInTheDocument();
    expect(within(dialog).getByText("no")).toBeInTheDocument();
  });

  it("regression has no clickable value list / modal", () => {
    renderPreview({
      taskType: "regression",
      targetCol: "file1:balance",
      targetName: "balance",
      visibleCols: FLAT.filter((c) => c.type === "numeric"),
      inputCols: FLAT.filter((c) => c.key !== "file1:balance"),
    });
    expect(document.querySelector(".dom-preview-values-btn")).toBeNull();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("regression: merged paragraph with row count, but NO value list and NO min→max range", () => {
    renderPreview({
      taskType: "regression",
      targetCol: "file1:balance",
      targetName: "balance",
      visibleCols: FLAT.filter((c) => c.type === "numeric"),
      inputCols: FLAT.filter((c) => c.key !== "file1:balance"),
    });
    // Goal + row count in one sentence (intermediate); no value list (regression can
    // extrapolate), no min/max range.
    expect(screen.getByText(/predict the value of/i)).toBeInTheDocument();
    expect(screen.getByText(/learned from 45,211 rows/i)).toBeInTheDocument();
    expect(screen.queryByText(/Estimating a number between/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Choosing/i)).not.toBeInTheDocument();
    expect(screen.queryByText("-8,019")).not.toBeInTheDocument();
    expect(screen.queryByText("102,127")).not.toBeInTheDocument();
    expect(document.querySelector(".dom-preview-goal-sub")).toBeNull();
    // The example cell fills the sampled row's REAL number (fixture row balance =
    // 1204), not the generic "a number" — the row and its answer belong together.
    expect(document.querySelector(".dom-preview-cell-filled")?.textContent).toBe("1204");
  });

  it("mismatch: numeric target under classification warns and offers a switch", async () => {
    const { onSwitchTask } = renderPreview({
      targetCol: "file1:balance",
      targetName: "balance",
      // balance is NOT in the nominal-only visibleCols → mismatch.
      visibleCols: FLAT.filter((c) => c.wekaType === "nominal"),
    });
    expect(screen.getByText(/doesn.t fit this task/i)).toBeInTheDocument();
    const btn = screen.getByRole("button", { name: /Switch to/i });
    await userEvent.click(btn);
    expect(onSwitchTask).toHaveBeenCalledWith("regression");
    // No example table is shown in the mismatch state.
    expect(document.querySelector(".dom-example")).toBeNull();
  });

  it("clustering: no target, discovers a new group column", () => {
    renderPreview({
      taskType: "clustering",
      targetCol: null,
      targetName: null,
      visibleCols: FLAT,
      inputCols: FLAT,
    });
    expect(screen.getByText(/group similar rows/i)).toBeInTheDocument();
    // The "discovered group" explanation is now the example's accessible name rather
    // than visible caption copy.
    expect(document.querySelector(".dom-example")?.getAttribute("aria-label")).toMatch(
      /discovered group/i,
    );
    expect(screen.getByText("Group A")).toBeInTheDocument();
    // No "fill in the blank" framing for clustering.
    expect(screen.queryByText("?")).not.toBeInTheDocument();
    // Clustering gets the same illustrative framing as the prediction branch.
    expect(document.querySelector(".dom-example")).not.toBeNull();
    expect(document.querySelectorAll(".dom-example-table")).toHaveLength(1);
  });

  // --- the example must read as an illustration, not a form ----------------------
  // (It can be asked about while "Click and ask" is armed, but it is never something to
  //  fill in and never a control in its own right; see the describe block below.)

  it("frames the example as an illustration with a skim-proof badge", async () => {
    renderPreview();
    await waitFor(() => expect(document.querySelector(".dom-example")).not.toBeNull());

    // The badge survives skimming in a way body copy does not.
    expect(document.querySelector(".dom-example-badge")?.textContent).toContain("Example");
    // The container carries the meaning for assistive tech; the looping, half-filled
    // row inside would just be noise.
    const frame = document.querySelector(".dom-example")!;
    expect(frame.getAttribute("role")).toBe("img");
    expect(frame.getAttribute("aria-label")).toMatch(/^Example\./);
    expect(frame.querySelector("[aria-hidden='true']")).not.toBeNull();
  });

  it("collapses the two example tables into one", async () => {
    renderPreview();
    // Was: a blank row, an arrow, then a filled row. Now one animated table.
    await waitFor(() =>
      expect(document.querySelectorAll(".dom-example-table")).toHaveLength(1),
    );
    expect(document.querySelector(".dom-preview-arrow")).toBeNull();
  });

  it("truncates a wide feature set to representative columns + a 'N more' cell", () => {
    // 16 features + target: only MAX_FEATURES_SHOWN (4) render, then "⋯ 12 more".
    const wideInputs: FlatCol[] = Array.from({ length: 16 }, (_, i) => ({
      name: `f${i}`,
      type: "numeric" as const,
      wekaType: "numeric" as const,
      key: `file1:f${i}`,
    }));
    renderPreview({ inputCols: wideInputs });
    expect(screen.getAllByText("⋯ 12 more").length).toBeGreaterThan(0);
    // The first four features show; the fifth does not (it's behind the "more" cell).
    expect(screen.getAllByText("f0").length).toBeGreaterThan(0);
    expect(screen.getAllByText("f3").length).toBeGreaterThan(0);
    expect(screen.queryByText("f4")).not.toBeInTheDocument();
    // The target column is still rendered (not scrolled off).
    expect(screen.getAllByText("y").length).toBeGreaterThan(0);
  });

  it("falls back to the most common value when the sampled row's answer is missing", async () => {
    // Real datasets carry missing cells; WEKA writes "?" for them. The example must
    // still show a single real answer rather than "?" or an empty cell.
    renderPreview({
      realFile: { ...FILE, preview: [[41, "teacher", 1204, "?"]] },
    });
    await waitFor(() =>
      // y's summary: no 39,922 vs yes 5,289 → the most common value stands in.
      expect(document.querySelector(".dom-preview-cell-filled")?.textContent).toBe("no"),
    );
  });

  it("degrades gracefully when the profile has no summary (mock fixture)", async () => {
    getDatasetProfile.mockResolvedValue({ ...profileWithSummary(), summary: null });
    renderPreview();
    // The merged goal paragraph still renders; no crash.
    expect(screen.getByText(/to predict/i)).toBeInTheDocument();
    expect(screen.getByText(/learned from 45,211 rows/i)).toBeInTheDocument();
    // Falls back to the store column's own values (["yes","no"]) for the inline list.
    // Scoped to the paragraph: the filled cell also reads "no" (the sampled row's
    // answer), which is resolved from the preview row and so survives a null summary.
    await waitFor(() => expect(screen.getByText(/either/i)).toBeInTheDocument());
    const goalPara = document.querySelector(".dom-preview-goal-text") as HTMLElement;
    expect(within(goalPara).getByText("yes")).toBeInTheDocument();
    expect(within(goalPara).getByText("no")).toBeInTheDocument();
    // No summary, but the example still shows a real single answer rather than blank.
    expect(document.querySelector(".dom-preview-cell-filled")?.textContent).toBe("no");
  });
});

// --- the example is a picture you can ask about ---------------------------------
//
// The frame is inert on its own and becomes a point-and-ask target only while "Click and
// ask" is armed, by DECLARING its question via data-ask-question. That declaration is the
// only thing that ever reaches the composer: the table inside draws a real sampled row, so
// the question is composed from the task type and the target column NAME alone — see
// exampleQuestion's privacy note and RAW_DATA_SELECTORS in features/assistant/screenContext.ts.

describe("PredictPreview — worked example: askable via Click-and-ask", () => {
  /** The declared question on the rendered frame, or null when it declares none. */
  const declared = () => document.querySelector(".dom-example")?.getAttribute("data-ask-question");

  it("is inert when the mode is off: nothing to click, nothing to focus", async () => {
    renderPreview();
    await waitFor(() => expect(document.querySelector(".dom-example")).not.toBeNull());

    // No button wrapper, so no tab stop that would do nothing on Enter while unarmed.
    expect(document.querySelector(".dom-example-btn")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /ask the assistant about this example/i }),
    ).toBeNull();
    const frame = document.querySelector(".dom-example")!;
    expect(frame.tagName).toBe("DIV");
    expect(frame.hasAttribute("tabindex")).toBe(false);
    // And no standing visual affordance — the ask-mode outline is the whole cue, so it
    // must not advertise itself when clicking it does nothing.
    expect(screen.queryByText(/ask about this/i)).toBeNull();
  });

  it("declares the conceptual question for point-and-ask", async () => {
    renderPreview();
    await waitFor(() => expect(document.querySelector(".dom-example")).not.toBeNull());
    // Compare against the builder rather than restating the copy, so the two can't drift.
    expect(declared()).toBe(exampleQuestion("classification", "y"));
  });

  it("keeps the whole frame out of the screen scrape", async () => {
    // Both attributes are required and orthogonal: this one is what keeps
    // captureScreenContext stripping the subtree, while data-ask-question lets the pick in.
    renderPreview();
    await waitFor(() => expect(document.querySelector(".dom-example")).not.toBeNull());
    expect(document.querySelector(".dom-example")?.hasAttribute("data-no-chat-context")).toBe(true);
  });

  it("the declared question carries NO values from the sampled row", async () => {
    // The privacy regression test. The fixture row is [41, "teacher", 1204, "no"] and it
    // IS rendered inside the frame — asserted first, so this can't pass vacuously.
    renderPreview();
    await waitFor(() => expect(document.querySelector(".dom-example")).not.toBeNull());
    expect(document.querySelector(".dom-example-table")?.textContent).toContain("teacher");

    // "no" is deliberately not asserted: it's a substring of ordinary English words.
    for (const cellValue of ["41", "teacher", "1204"]) {
      expect(declared()).not.toContain(cellValue);
    }
    // Nor the column headers pasted as a run, the way an elementText() scrape would.
    expect(declared()).not.toContain("age job balance");
  });

  it("clustering declares the group-discovery question, not a prediction one", async () => {
    renderPreview({
      taskType: "clustering",
      targetCol: null,
      targetName: null,
      visibleCols: FLAT,
      inputCols: FLAT,
    });
    await waitFor(() => expect(document.querySelector(".dom-example")).not.toBeNull());

    expect(declared()).toMatch(/new `group` column/);
    expect(declared()).toMatch(/finding groups of similar rows/);
    expect(declared()).not.toContain("predicting");
  });

  it("regression names its own target", async () => {
    renderPreview({
      taskType: "regression",
      targetCol: "file1:balance",
      targetName: "balance",
      visibleCols: FLAT.filter((c) => c.wekaType === "numeric"),
      inputCols: FLAT.filter((c) => c.key !== "file1:balance"),
    });
    await waitFor(() => expect(document.querySelector(".dom-example")).not.toBeNull());

    expect(declared()).toMatch(/predicting `balance`/);
  });

  it("declares nothing in the states that render no example", () => {
    // Mismatch: the frame is replaced by the warning banner…
    const { unmount } = renderPreview({
      targetCol: "file1:balance",
      targetName: "balance",
      visibleCols: FLAT.filter((c) => c.wekaType === "nominal"),
    });
    expect(document.querySelector(".dom-example")).toBeNull();
    unmount();

    // …and a supervised task with no target yet shows only the goal sentence. Offering a
    // question about a picture that isn't on screen would be incoherent.
    renderPreview({ targetCol: null, targetName: null });
    expect(document.querySelector(".dom-example")).toBeNull();
  });
});
