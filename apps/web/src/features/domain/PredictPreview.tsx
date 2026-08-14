/**
 * Domain-stage "predict preview" — a live, deterministic block that makes the
 * consequence of the current task + target choice concrete, so users aren't left
 * guessing what "classification on `y`" actually means. Sits below the DomainTopline
 * (task + target selects) and above the column cards.
 *
 * Three parts, mirroring the design mockup:
 *   1. Goal statement — the shared `summarySentence` (same wording as SummaryRail)
 *      plus a subline listing the target's real values / numeric range and row count.
 *   2. Example table — a real sample row (from the dataset preview) with the target
 *      cell blank, then filled, so "predict" is shown, not just described.
 *   3. Mismatch notice — when the chosen target can't be used for the chosen task
 *      (the same rule the target select applies), a warning + one-click switch.
 *
 * Everything is derived from props + one cached profile fetch (min/max and whole-
 * dataset category frequencies), so it updates instantly on every selection change
 * and degrades gracefully for mock fixtures (no `summary`) — qualitative text still
 * renders, only the precise figures are dropped.
 */
import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

import type { MlExpertise } from "@/api/auth";
import {
  getDatasetProfile,
  nominalValueShares,
  type AttributeSummary,
} from "@/api/datasets";
import type { ColumnType, ParsedFile, TaskType, WekaColumnType } from "@/api/types";
import { Icon } from "@/components/Icon";
import { ASK_QUESTION_ATTR } from "@/features/assistant/screenContext";
import { Bars, type BarRow } from "@/features/explore/ChartBars";
import { ExploreModal } from "@/features/explore/ExploreModal";

import { columnValuesIntro, predictParagraph, summarySentence } from "./predictCopy";
import { useExampleCycle, type ExamplePhase } from "./useExampleCycle";

/** One flattened column as computed in DomainStage (a subset of what we need here). */
export interface FlatCol {
  name: string;
  type: ColumnType;
  wekaType?: WekaColumnType;
  key: string;
}

interface PredictPreviewProps {
  taskType: TaskType | null;
  targetCol: string | null;
  targetName: string | null;
  /** Columns the current task can legally use as the target (DomainStage.visibleCols). */
  visibleCols: FlatCol[];
  inputCols: FlatCol[];
  realFile: ParsedFile;
  datasetId: string | undefined;
  mlExpertise: MlExpertise;
  /** Switch to another task (wired to DomainStage's telemetry+persist setTaskType). */
  onSwitchTask: (task: TaskType) => void;
}

const MAX_VALUES_SHOWN = 4;
const numberFmt = new Intl.NumberFormat("en-NZ");

const TASK_SWITCH_LABEL: Record<MlExpertise, Record<"classification" | "regression", string>> = {
  beginner: {
    classification: "Guess the value",
    regression: "Estimate a number",
  },
  intermediate: { classification: "Classification", regression: "Regression" },
  advanced: { classification: "Classification", regression: "Regression" },
};

/** Join a value list into "a, b or c" / "a, b and N others" prose. */
function listValues(values: string[], distinct: number): ReactNode {
  const shown = values.slice(0, MAX_VALUES_SHOWN);
  const chip = (v: string) => <strong key={v}>{v}</strong>;
  // Comma-join a set of values (plain-text commas between the bold chips), no
  // trailing separator. Used for the leading items before the final connector.
  const commaJoin = (vals: string[]): ReactNode =>
    vals.map((v, i) => (
      <span key={v}>
        {i > 0 ? ", " : ""}
        {chip(v)}
      </span>
    ));

  const remaining = distinct - shown.length;
  if (remaining > 0) {
    // "a, b, c, d and N others" — no Oxford comma before "and".
    return (
      <>
        {commaJoin(shown)} and {numberFmt.format(remaining)} other{remaining === 1 ? "" : "s"}
      </>
    );
  }
  if (shown.length <= 1) return <>{shown.map(chip)}</>;
  // "a, b, c or d" — leading items comma-joined, final item after "or" (no Oxford comma).
  return (
    <>
      {commaJoin(shown.slice(0, -1))} or {chip(shown[shown.length - 1])}
    </>
  );
}

/**
 * The single value the model fills into the target cell of the example table.
 *
 * A prediction produces exactly ONE answer, so this must never render the value list
 * ("yes or no") — that would describe the space of answers, which is the goal
 * paragraph's job (see `classificationValues`), not this cell's.
 *
 * Prefers the sampled row's own value: the feature cells beside it are that row's real
 * values, so using its real answer makes the example self-consistent — these features
 * produced this answer. Falls back through the most common value, then the column's
 * declared values, then a safe generic, so a missing cell or a mock fixture can't leave
 * the cell blank.
 */
function filledAnswerText(
  sampleValue: string | number | undefined,
  taskType: "classification" | "regression",
  summary: AttributeSummary | undefined,
  fallbackValues: string[] | undefined,
): string {
  const sampled = sampleValue === undefined ? "" : String(sampleValue).trim();
  // WEKA writes "?" for a missing cell; treat it as absent rather than showing it.
  if (sampled && sampled !== "?") return sampled;

  if (taskType === "regression") return "a number";

  const mostCommon = nominalValueShares(summary, 1)[0]?.value;
  if (mostCommon) return mostCommon;
  const declared = fallbackValues?.[0];
  if (declared) return declared;
  return "a category"; // no value info (mock/edge) — safe generic
}

/**
 * The conceptual question the worked example hands to point-and-ask, via the frame's
 * `data-ask-question` attribute (see ExampleFrame and ASK_QUESTION_ATTR).
 *
 * PRIVACY — this is the string that discharges the declaring component's half of the
 * data-ask-question contract, so it is composed ONLY from the task type and the target
 * COLUMN NAME. It must never interpolate a cell value, a value list, or text scraped from
 * the example table: that table renders a real sampled row (`realFile.preview[0]`) and is
 * blocklisted from the assistant everywhere else (RAW_DATA_SELECTORS in
 * features/assistant/screenContext.ts). The question is conceptual — "what is this
 * showing me" — so it needs no data to be useful, which is exactly what lets the frame be
 * askable without weakening that blocklist.
 *
 * Returns null for a state that renders no example frame, so the attribute is simply
 * absent and the mode refuses the click, rather than offering a question about a picture
 * that isn't on screen.
 */
export function exampleQuestion(
  taskType: TaskType | null,
  targetName: string | null,
): string | null {
  if (taskType === "clustering") {
    return (
      "The example table on this screen shows each of my rows getting a new `group` " +
      "column. What is it showing me, and how does it relate to finding groups of " +
      "similar rows in my data?"
    );
  }
  if ((taskType === "classification" || taskType === "regression") && targetName) {
    return (
      "The example table on this screen shows a row from my data with the `" +
      targetName +
      "` cell blank, then filled in. What is it showing me, and how does it relate to " +
      "predicting `" +
      targetName +
      "`?"
    );
  }
  return null;
}

/**
 * The inline value list for a classification target, folded into the goal paragraph
 * (e.g. "either <no> or <yes>", "one of <a>, <b> … and 8 others"). Whole-dataset
 * summary first, falling back to the column's own values; null when there's no value
 * info (mock/edge) so the paragraph reads without it. Values render bold-plain.
 *
 * When `onShowAll` is provided, the whole list is wrapped in an inline button that
 * opens the "all values" modal — so clicking anywhere in the parenthetical reveals
 * every category, not just the shown few. Omitted (mock/edge) → plain, non-clickable.
 */
function classificationValues(
  summary: AttributeSummary | undefined,
  fallbackValues: string[] | undefined,
  onShowAll?: () => void,
): ReactNode | null {
  const shares = nominalValueShares(summary, MAX_VALUES_SHOWN);
  const distinct = summary?.distinct ?? summary?.unique;
  let list: ReactNode | null = null;
  if (shares.length > 0) {
    const total = typeof distinct === "number" ? distinct : shares.length;
    list = (
      <>
        {total === 2 ? "either " : "one of "}
        {listValues(
          shares.map((s) => s.value),
          total,
        )}
      </>
    );
  } else if (fallbackValues && fallbackValues.length > 0) {
    list = (
      <>
        {fallbackValues.length === 2 ? "either " : "one of "}
        {listValues(fallbackValues, fallbackValues.length)}
      </>
    );
  }
  if (list === null) return null;
  if (!onShowAll) return list;
  return (
    <button type="button" className="dom-preview-values-btn" onClick={onShowAll}>
      {list}
    </button>
  );
}

/**
 * A single-row example table. This is an *illustrative* table, not a browsable one:
 * the point is to show "the model fills in this blank", so we truncate to a few
 * representative features plus a muted "⋯ N more" cell (Gmail-recipients / GitHub-
 * file-list pattern), keeping the target column visible with no horizontal scroll.
 */
const MAX_FEATURES_SHOWN = 4;

/**
 * The target cell for a phase of the example loop: blank while the inputs arrive, the
 * loader while "predicting", then the answer.
 */
function targetCellFor(
  phase: ExamplePhase,
  filledText: string,
): { text: string; kind: "blank" | "filled" | "predicting" } {
  if (phase === "filling") return { text: "?", kind: "blank" };
  if (phase === "predicting") return { text: "", kind: "predicting" };
  return { text: filledText, kind: "filled" };
}

/**
 * Containment + de-emphasis for the worked example: a tinted, dashed, non-selectable
 * region with a badge that survives skimming. Dashed is the convention for
 * "illustrative, not real" — and on this screen it now means ONLY that (the truncation
 * cell's dashed rules were removed), so the signal isn't diluted.
 *
 * It is inert on its own, and askable while "Click and ask" is armed — the two data
 * attributes below are what make that combination safe, and BOTH are required:
 *
 *   data-no-chat-context  keeps the whole subtree out of the screen-context scrape AND
 *                         out of a scrape-based pick, because the table draws a REAL
 *                         sampled row from the participant's data.
 *   data-ask-question     opts the frame back into point-and-ask with a curated,
 *                         value-free sentence (`exampleQuestion`) instead of that scrape.
 *
 * Neither alone is correct: without the first the row leaks, without the second the
 * example — the screen's least self-explanatory element — can't be asked about at all.
 *
 * Not a <button>: the frame has no action of its own (unlike `.dom-chip` or `.xp-tile`,
 * which open modals whether or not ask-mode is on), so making it focusable would add a
 * tab stop that does nothing on Enter for as long as the mode is off.
 *
 * `aria-hidden` on the contents: the description is the frame's accessible name, and a
 * looping, half-filled row would be noise to a screen reader.
 */
function ExampleFrame({
  description,
  question,
  children,
}: {
  /** What the example shows. Not rendered visibly — the badge plus the animation carry
   *  that for sighted users — but it is the container's accessible name, since the
   *  table inside is aria-hidden and would otherwise convey nothing. */
  description: string;
  /** The conceptual question this example declares for point-and-ask. Null leaves the
   *  attribute off, so the frame is a plain picture the mode will refuse — defensive,
   *  since every branch that renders a frame has a question. */
  question: string | null;
  children: React.ReactNode;
}) {
  return (
    <div
      className="dom-example"
      role="img"
      aria-label={`Example. ${description}`}
      data-no-chat-context
      // Conditional spread, not `data-ask-question={question}`: an empty attribute reads
      // as a declaration of "" to pickAskTarget, and null must mean "not askable".
      {...(question ? { [ASK_QUESTION_ATTR]: question } : {})}
    >
      <div className="dom-example-head" aria-hidden="true">
        <span className="dom-example-badge">
          <Icon name="info" size={12} />
          Example
        </span>
      </div>
      <div aria-hidden="true">{children}</div>
    </div>
  );
}

/**
 * The three blinking dots the chat panel uses, reused as the "predicting" loader.
 * Dots only — no label — so the cell stays the width of an answer rather than jumping
 * to fit a word. The accessible name carries the meaning the visible word used to.
 */
function PredictingDots() {
  return (
    <span className="dom-preview-predicting" role="img" aria-label="Predicting">
      <span className="typing-dot" />
      <span className="typing-dot" />
      <span className="typing-dot" />
    </span>
  );
}

function ExampleTable({
  featureCols,
  sampleByName,
  targetName,
  targetCell,
  revealCount,
}: {
  featureCols: FlatCol[];
  sampleByName: Map<string, string | number>;
  targetName: string | null;
  targetCell: { text: string; kind: "blank" | "filled" | "new" | "predicting" } | null;
  /** How many feature cells are revealed; the rest render empty (never absent, so the
   *  column widths can't shift as the row fills in). */
  revealCount: number;
}) {
  const shown = featureCols.slice(0, MAX_FEATURES_SHOWN);
  const hidden = featureCols.length - shown.length;
  const moreRevealed = revealCount >= shown.length;
  return (
    <div className="xp-prev-tablewrap dom-preview-tablewrap">
      <table className="xp-prev-table dom-example-table">
        <thead>
          <tr>
            {shown.map((c) => (
              <th key={c.key} className={c.type === "numeric" ? "xp-col-num" : ""}>
                {c.name}
              </th>
            ))}
            {hidden > 0 && (
              <th className="dom-preview-cell-more">
                ⋯ {hidden} more
              </th>
            )}
            {targetName && <th className="dom-preview-th-target">{targetName}</th>}
          </tr>
        </thead>
        <tbody>
          <tr>
            {shown.map((c, i) => {
              const v = sampleByName.get(c.name);
              const revealed = i < revealCount;
              return (
                <td
                  key={c.key}
                  className={
                    (c.type === "numeric" ? "xp-col-num " : "") +
                    "dom-example-cell" +
                    (revealed ? " is-in" : "")
                  }
                >
                  {/* Always render the value; opacity carries the reveal so the cell
                      keeps its width from the first frame. */}
                  {v === undefined || v === "" ? "—" : String(v)}
                </td>
              );
            })}
            {hidden > 0 && (
              <td
                className={
                  "dom-preview-cell-more dom-example-cell" + (moreRevealed ? " is-in" : "")
                }
              >
                ⋯
              </td>
            )}
            {targetName && targetCell && (
              <td className={`dom-preview-cell-${targetCell.kind}`}>
                {targetCell.kind === "predicting" ? <PredictingDots /> : targetCell.text}
              </td>
            )}
          </tr>
        </tbody>
      </table>
    </div>
  );
}

export function PredictPreview({
  taskType,
  targetCol,
  targetName,
  visibleCols,
  inputCols,
  realFile,
  datasetId,
  mlExpertise,
  onSwitchTask,
}: PredictPreviewProps) {
  const { data: profile } = useQuery({
    queryKey: ["dataset", "profile", datasetId ?? "none"],
    queryFn: () => getDatasetProfile(datasetId as string),
    enabled: Boolean(datasetId),
    staleTime: Infinity,
  });
  // Whether the "all values of <target>" modal is open (opened from the clickable
  // value list in the goal paragraph). Declared before the early returns per the
  // Rules of Hooks.
  const [showAllValues, setShowAllValues] = useState(false);
  // Drives the example (inputs appear → loader dots → the answer lands). Plays once
  // per selection: the replay key is the two dropdowns, so choosing a different task or
  // target replays it, while unrelated re-renders (the profile query resolving, a note
  // being edited) leave the settled row alone. Before the early returns, per the Rules
  // of Hooks.
  const exampleCellCount =
    Math.min(inputCols.length, MAX_FEATURES_SHOWN) +
    (inputCols.length > MAX_FEATURES_SHOWN ? 1 : 0);
  const cycle = useExampleCycle(exampleCellCount, `${taskType ?? ""}:${targetName ?? ""}`);

  if (!taskType) return null;

  const needsTarget = taskType === "classification" || taskType === "regression";

  // Sample row keyed by column name (preview[0] is column-index-aligned to columns).
  const sampleByName = new Map<string, string | number>();
  const sample = realFile.preview[0];
  if (sample) {
    realFile.columns.forEach((c, i) => {
      const v = sample[i];
      if (v !== undefined) sampleByName.set(c.name, v);
    });
  }

  const summaryByName = new Map<string, AttributeSummary>();
  for (const a of profile?.summary ?? []) {
    if (a && typeof a.name === "string") summaryByName.set(a.name, a);
  }
  const targetSummary = targetName ? summaryByName.get(targetName) : undefined;
  const targetValues = realFile.columns.find((c) => c.name === targetName)?.values;

  // Mismatch: a target is chosen but the current task can't use it (same rule the
  // target <select> applies via visibleCols).
  const mismatch =
    needsTarget &&
    !!targetCol &&
    !visibleCols.some((c) => c.key === targetCol);

  if (mismatch && targetName) {
    const suggested: "classification" | "regression" =
      taskType === "classification" ? "regression" : "classification";
    const reason =
      taskType === "classification"
        ? `${targetName} looks like a number to estimate, not a set of groups.`
        : `${targetName} contains categories, not numbers, so there's no number to estimate.`;
    return (
      <section className="dom-preview-inner">
        <div className="xp-banner dom-preview-mismatch">
          <span className="xp-banner-icon" aria-hidden="true">
            ⚠
          </span>
          <div>
            <div className="xp-banner-title">
              <code>{targetName}</code> doesn&rsquo;t fit this task
            </div>
            <p className="xp-banner-body">{reason}</p>
            <button
              type="button"
              className="btn btn-ghost btn-sm dom-preview-switch"
              onClick={() => onSwitchTask(suggested)}
            >
              Switch to &ldquo;{TASK_SWITCH_LABEL[mlExpertise][suggested]}&rdquo;
            </button>
          </div>
        </div>
      </section>
    );
  }

  // Clustering: no target; the model discovers groups and adds a new column.
  if (taskType === "clustering") {
    return (
      <section className="dom-preview-inner">
        <div className="dom-preview-goal">
          <div>
            <p className="dom-preview-goal-text">
              {summarySentence(mlExpertise, taskType, null, null)}
            </p>
            <p className="dom-preview-goal-sub">
              GLAMLI will examine all {numberFmt.format(realFile.rows)} rows and suggest groups it
              finds.
            </p>
          </div>
        </div>
        <ExampleFrame
          description="Each of your rows gets a new column showing its discovered group."
          question={exampleQuestion(taskType, null)}
        >
          <ExampleTable
            featureCols={inputCols}
            sampleByName={sampleByName}
            targetName="group"
            targetCell={
              cycle.phase === "done"
                ? { text: "Group A", kind: "new" }
                : targetCellFor(cycle.phase, "Group A")
            }
            revealCount={cycle.revealCount}
          />
        </ExampleFrame>
      </section>
    );
  }

  // Classification / regression with a chosen target.
  if (!targetName) {
    return (
      <section className="dom-preview-inner">
        <div className="dom-preview-goal">
          <p className="dom-preview-goal-text">
            {summarySentence(mlExpertise, taskType, null, null)}
          </p>
        </div>
      </section>
    );
  }

  // The example row's own answer, so the demo reads "these features → this answer"
  // rather than listing every value the column can take.
  const filledText = filledAnswerText(
    targetName ? sampleByName.get(targetName) : undefined,
    taskType,
    targetSummary,
    targetValues,
  );
  // Full value list for the modal (every category + count + share), or null when
  // there's no summary (mock/edge) — in which case the list isn't made clickable.
  const allValueRows: BarRow[] | null =
    taskType === "classification" && targetSummary
      ? nominalValueShares(targetSummary).map((s) => ({
          label: s.value,
          count: s.count,
          value: `${s.pct.toFixed(1)}%`,
        }))
      : null;
  const values =
    taskType === "regression"
      ? null
      : classificationValues(
          targetSummary,
          targetValues,
          allValueRows ? () => setShowAllValues(true) : undefined,
        );

  return (
    <section className="dom-preview-inner">
      <div className="dom-preview-goal">
        <p className="dom-preview-goal-text">
          {predictParagraph(
            mlExpertise,
            taskType,
            targetName,
            numberFmt.format(realFile.rows),
            values,
          )}
        </p>
      </div>
      <ExampleFrame
        description="Once trained, given a new row, the model fills in the blank."
        question={exampleQuestion(taskType, targetName)}
      >
        <ExampleTable
          featureCols={inputCols}
          sampleByName={sampleByName}
          targetName={targetName}
          targetCell={targetCellFor(cycle.phase, filledText)}
          revealCount={cycle.revealCount}
        />
      </ExampleFrame>
      {showAllValues && allValueRows && (
        <ExploreModal
          onClose={() => setShowAllValues(false)}
          ariaLabel={`All values of ${targetName}`}
        >
          <div className="xp-modal-eyebrow mono">COLUMN VALUES</div>
          <h2 className="xp-modal-title mono">{targetName}</h2>
          <p className="xp-modal-description">
            {columnValuesIntro(
              mlExpertise,
              targetName,
              allValueRows.length,
              numberFmt.format(realFile.rows),
            )}
          </p>
          <Bars rows={allValueRows} />
        </ExploreModal>
      )}
    </section>
  );
}
