/**
 * The categories cast's preview table — which values the model will see, and which the
 * merge threshold folds into "other".
 *
 * Replaced the per-value frequency bars for this cast. The bars carried each value's NAME
 * only in a `<title>` tooltip, so the most important fact about a categorical column — what
 * the categories actually are — required hovering every bar. A table names them outright.
 *
 * Unlike the binned table there are no "≈" markers anywhere: WEKA reports real per-value
 * counts, and the merge rule (`MergeInfrequentNominalValues -N`) is a plain minimum-rows
 * threshold we apply ourselves, so every figure here is a reproducible fact.
 *
 * The one thing that is NOT complete is the value list itself: the backend caps it at the
 * 200 most frequent. `preview.truncated` says so in the footnote rather than letting the
 * table imply it lists everything.
 */
import { useState } from "react";

import { collapsePlan, type ValuePreview, type ValuePreviewRow } from "./binPreview";

const numberFmt = new Intl.NumberFormat("en-NZ");

interface Props {
  preview: ValuePreview;
  /** True once the user has set a threshold — gates the status column and "other" row. */
  merging: boolean;
  columnName: string;
}

export function ValuePreviewTable({ preview, merging, columnName }: Props) {
  const [expanded, setExpanded] = useState(false);
  const { rows, total, distinct, truncated, mergedCount, mergedRows } = preview;
  const plan = collapsePlan(rows.length, expanded);
  const maxCount = Math.max(...rows.map((r) => r.count), 0);

  const visible: (ValuePreviewRow | "gap")[] = plan
    ? [...rows.slice(0, plan.head), "gap" as const, ...rows.slice(rows.length - plan.tail)]
    : rows;

  // What the model ends up learning from: the values that survive, plus one "other" if
  // anything merged.
  const kept = rows.filter((r) => !r.merged).length;
  const categories = mergedCount > 0 ? kept + 1 : distinct;

  return (
    <div className="bin-preview">
      <table>
        <caption className="bin-preview-lead">
          The model will see{" "}
          <strong>
            {truncated && mergedCount === 0 ? "about " : ""}
            {numberFmt.format(categories)} categories
          </strong>{" "}
          for {columnName}
          {mergedCount > 0
            ? ` — ${numberFmt.format(kept)} on their own, plus "other".`
            : "."}
        </caption>
        <thead>
          <tr>
            <th scope="col">Value</th>
            <th scope="col" className="bp-num">
              Rows
            </th>
            <th scope="col">Share</th>
            {merging && <th scope="col">In the model</th>}
          </tr>
        </thead>
        <tbody>
          {visible.map((row) =>
            row === "gap" ? (
              <tr className="bp-collapse" key="gap">
                <td colSpan={merging ? 4 : 3}>
                  <button type="button" onClick={() => setExpanded(true)}>
                    Show {numberFmt.format(plan!.hidden)} more values
                  </button>
                </td>
              </tr>
            ) : (
              <tr key={row.value} className={row.merged ? "bp-row-merged" : undefined}>
                <td className="bp-range">{row.value}</td>
                <td className="bp-count">{numberFmt.format(row.count)}</td>
                <td className="bp-share">
                  <span className="bp-share-track" aria-hidden="true">
                    <span
                      className={"bp-share-bar" + (row.merged ? " is-merged" : "")}
                      style={{
                        width: maxCount > 0 ? `${((row.count / maxCount) * 100).toFixed(1)}%` : "0%",
                      }}
                    />
                  </span>
                  <span className="bp-share-pct">{(row.share * 100).toFixed(1)}%</span>
                </td>
                {merging && (
                  <td className="bp-status">
                    {row.merged ? (
                      <span className="bp-status-merged">merged → other</span>
                    ) : (
                      "kept"
                    )}
                  </td>
                )}
              </tr>
            ),
          )}

          {/* What "other" actually becomes — the merge slider's consequence, totalled so the
              user doesn't have to add it up themselves. */}
          {merging && mergedCount > 0 && (
            <tr className="bp-row-total">
              <td className="bp-range">other</td>
              <td className="bp-count">
                {truncated ? "≥" : ""}
                {numberFmt.format(mergedRows)}
              </td>
              <td className="bp-share">
                <span className="bp-share-pct">
                  {truncated ? "≥" : ""}
                  {total > 0 ? ((mergedRows / total) * 100).toFixed(1) : "0.0"}%
                </span>
              </td>
              <td className="bp-status">
                {numberFmt.format(mergedCount)} value{mergedCount === 1 ? "" : "s"} merged
              </td>
            </tr>
          )}
        </tbody>
      </table>

      <p className="bin-preview-note mono">
        {truncated
          ? `Showing the ${numberFmt.format(rows.length)} most common of ` +
            `${numberFmt.format(distinct)} values; the rest are rarer still` +
            (merging ? ` and would all merge into "other".` : `.`)
          : `All ${numberFmt.format(distinct)} values, most common first. Counts are exact.`}
      </p>
    </div>
  );
}
