/**
 * The binned cast's preview table — what groups the model will actually receive.
 *
 * Replaced the density stripe for this cast: a stripe shows the column's shape, but the
 * question here is "what are my groups, and how big is each", which is a list, not a picture.
 * (The plain-numeric and categories casts still use the stripe / value bars.)
 *
 * Row data comes from `binPreview.ts`, which owns the epistemic rules. This component only
 * renders — but it renders the `estimated` flag prominently, because a table of right-aligned
 * numerals implies precision that equal-frequency figures do not have.
 *
 * A real <table> with a <caption> and column scopes, deliberately: it IS tabular data, and
 * screen readers should get the row/column relationships.
 */
import { useState } from "react";

import {
  collapsePlan,
  rangeLabel,
  type BinPreview,
  type BinPreviewRow,
} from "./binPreview";

const numberFmt = new Intl.NumberFormat("en-NZ");

interface Props {
  preview: BinPreview;
  /** "group"/"bin" per tier — passed in so the noun matches the rest of the panel. */
  word: { one: string; many: string };
  columnName: string;
}

export function BinPreviewTable({ preview, word, columnName }: Props) {
  const [expanded, setExpanded] = useState(false);
  const { rows, estimated, total } = preview;
  const plan = collapsePlan(rows.length, expanded);
  const maxCount = Math.max(...rows.map((r) => r.count), 0);

  // Collapsed: first `head` rows, a "show more" row, then the last `tail`.
  const visible: (BinPreviewRow | "gap")[] = plan
    ? [
        ...rows.slice(0, plan.head),
        "gap" as const,
        ...rows.slice(rows.length - plan.tail),
      ]
    : rows;

  return (
    <div className="bin-preview">
      <table>
        <caption className="bin-preview-lead">
          The model will see these{" "}
          <strong>
            {estimated ? "up to " : ""}
            {rows.length} {word.many}
          </strong>{" "}
          instead of exact {columnName} values.
        </caption>
        <thead>
          <tr>
            <th scope="col">{capitalize(word.one)}</th>
            <th scope="col">Range</th>
            <th scope="col" className="bp-num">
              Rows
            </th>
            <th scope="col">Share</th>
          </tr>
        </thead>
        <tbody>
          {visible.map((row) =>
            row === "gap" ? (
              <tr className="bp-collapse" key="gap">
                <td colSpan={4}>
                  <button type="button" onClick={() => setExpanded(true)}>
                    Show {plan!.hidden} more {word.many}
                  </button>
                </td>
              </tr>
            ) : (
              <tr key={row.index}>
                <td className="bp-group mono">{row.index}</td>
                <td className="bp-range">{rangeLabel(row, estimated)}</td>
                <td className="bp-count">
                  {estimated ? "≈" : ""}
                  {numberFmt.format(row.count)}
                </td>
                <td className="bp-share">
                  <span className="bp-share-track" aria-hidden="true">
                    <span
                      className="bp-share-bar"
                      style={{
                        width: maxCount > 0 ? `${((row.count / maxCount) * 100).toFixed(1)}%` : "0%",
                      }}
                    />
                  </span>
                  <span className="bp-share-pct">
                    {estimated ? "≈" : ""}
                    {(row.share * 100).toFixed(1)}%
                  </span>
                </td>
              </tr>
            ),
          )}
        </tbody>
      </table>

      <p className="bin-preview-note mono">
        {estimated
          ? `Ranges and counts are estimates; exact boundaries are set when the model trains. ` +
            `${capitalize(word.many)} are sized to hold roughly the same number of rows each.`
          : `These boundaries are exact — they don't change when the model trains. ` +
            `Counts are the real number of rows in each ${word.one}, across all ` +
            `${numberFmt.format(total)} rows.`}
      </p>
    </div>
  );
}

function capitalize(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}
