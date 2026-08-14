/**
 * The Predict stage's spreadsheet: the participant's columns as a header row, one
 * editable row, and a sticky target column the model fills in.
 *
 * The framing is the point. A stacked form asks the participant to fill in settings; a
 * sheet shows them what they are actually doing — adding a row to their own dataset and
 * asking the model for the one cell they don't have. The column order and the `?` in the
 * target cell carry that. (There is no row-number gutter: with exactly one row it would
 * label nothing while permanently costing width a wide dataset cannot spare.)
 *
 * A wide dataset overflows the card, and nothing about a clipped table says so — a
 * participant who cannot see twelve of their sixteen columns may not know to look for
 * them. The floating "… N more" cue names the count while the sheet sits at its start
 * position, and steps out of the way once they scroll. N is *measured* from the header
 * cells' geometry rather than derived from the field count, so it stays truthful at any
 * window width.
 *
 * **Categorical cells are dropdowns over the real training domain.** An earlier version
 * of this form deliberately used free text, on the grounds that a closed list "would only
 * lie about the domain" — but that predates the dataset profile carrying WEKA's actual
 * nominal value set. Now that the real values are available, the closed list is the more
 * honest control: those values are precisely what the trained model accepts, and anything
 * else is rejected by its nominal-domain check (a 422 the participant can do nothing
 * useful with). Numeric cells stay free-entry number inputs, where any value is legal.
 *
 * Two affordances replace the old per-cell ⓘ popover:
 *  - the **hint strip** under the sheet, which describes whichever cell has focus using
 *    the real distribution of that column (most-common values, or the observed range);
 *  - a **caution marker** on any column the Domain stage flagged as possible target
 *    leakage — surfaced here because Predict is where it bites: such a column's value
 *    would not really be known at the moment you'd want the prediction.
 */
import { useCallback, useEffect, useRef, useState } from "react";

import { type AttributeSummary } from "@/api/datasets";
import type { TaskType } from "@/api/types";
import { Icon } from "@/components/Icon";
import { ASK_QUESTION_ATTR } from "@/features/assistant/screenContext";
import { humanizeColumnName } from "@/lib/columns";

import type { LeakageNote } from "./usePredictInfo";
import type { PredictField } from "./usePredict";

/**
 * The conceptual question this sheet hands to point-and-ask, via the card's
 * `data-ask-question` attribute (see ASK_QUESTION_ATTR).
 *
 * PRIVACY — this string discharges the declaring component's half of the
 * data-ask-question contract, so it is composed ONLY from the task type and the target
 * COLUMN NAME. It must never interpolate a cell value, a value list, or text scraped from
 * the sheet. Three things in this card render real participant data — the dropdown
 * `<option>` lists are the column's actual nominal training domain, the seeded cell
 * defaults are the most-common value / numeric mean, and the hint strip quotes the real
 * distribution — which is why the card also carries `data-no-chat-context`. The question
 * is conceptual ("what is this form for"), so it needs none of that to be useful.
 *
 * Without this, a click on the card scraped its text and asked
 * `What does "age job marital balance y admin. blue-collar … " mean?` — a list of the
 * participant's headers and values rather than a question, and a leak besides.
 *
 * Unlike `exampleQuestion` in features/domain/PredictPreview.tsx — the other declaring
 * component — this NEVER returns null. That one guards a picture which some states don't
 * render at all; the sheet is always on screen, so a null would pair with
 * data-no-chat-context to leave the page's main element both unaskable and unreadable.
 * An unknown task type just drops the target clause.
 *
 * Self-locating on purpose ("This screen shows…"): askQuestionFor returns a declared
 * question verbatim, with no stage locator appended.
 */
export function sheetQuestion(taskType: TaskType | null, targetName: string | null): string {
  const tail =
    " What is this form for, what should I be entering, and how does the model use what " +
    "I type?";
  if (taskType === "clustering") {
    return (
      "This screen shows a form where I fill in one row of my own data — the model then " +
      "tells me which group that row falls into." +
      tail
    );
  }
  if ((taskType === "classification" || taskType === "regression") && targetName) {
    const verb = taskType === "regression" ? "estimates" : "predicts";
    return (
      "This screen shows a form where I fill in one row of my own data — the model then " +
      verb +
      " the `" +
      targetName +
      "` cell for that row." +
      tail
    );
  }
  // No task type, or a supervised task with no target yet: same framing, no column name.
  return (
    "This screen shows a form where I fill in one row of my own data — the model then " +
    "fills in the remaining cell." +
    tail
  );
}

interface PredictSheetProps {
  fields: PredictField[];
  values: Record<string, string | number>;
  onChange: (key: string, value: string | number) => void;
  /** The target column's plain name — the header of the model-filled column. */
  targetName: string;
  /** Task type, for the declared point-and-ask question only (see sheetQuestion). */
  taskType: TaskType | null;
  /** The predicted value to show in the target cell; null before the first predict. */
  predicted: string | null;
  /** True when a cell changed since `predicted` was produced (so it's out of date). */
  stale: boolean;
  summaryFor: (columnName: string) => AttributeSummary | undefined;
  valuesFor: (columnName: string) => string[];
  descriptionFor: (fieldKey: string) => string;
  leakageFor: (columnName: string) => LeakageNote | null;
}

function formatNum(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100);
}

/**
 * The hint line for a focused cell: the participant's own Domain note when they wrote
 * one, then what the column actually looks like in their data. Everything here is
 * observed, so it guides without over-claiming.
 */
function hintFor(
  field: PredictField,
  summary: AttributeSummary | undefined,
  values: string[],
  description: string,
  leak: LeakageNote | null,
): { text: string; caution: string | null } {
  const parts: string[] = [];
  if (description) parts.push(description);

  if (values.length > 0) {
    const shown = values.slice(0, 4).join(", ");
    parts.push(
      values.length > 4
        ? `${values.length} values in your data — most common: ${shown}`
        : `values in your data: ${shown}`,
    );
  } else {
    const numeric = summary?.numeric;
    if (numeric && (numeric.min != null || numeric.max != null)) {
      const range = `${numeric.min != null ? formatNum(numeric.min) : "?"}–${
        numeric.max != null ? formatNum(numeric.max) : "?"
      }`;
      parts.push(
        numeric.mean != null
          ? `number · your data ranges ${range}, averaging ${formatNum(numeric.mean)}`
          : `number · your data ranges ${range}`,
      );
    } else {
      parts.push(field.type === "numeric" ? "number" : "text");
    }
  }

  // The caution is deliberately last and separate: it colours the strip, and it is the
  // one part of the hint that is a judgement rather than an observation.
  const caution = leak
    ? leak.grounded || leak.theorized || "may not be known at prediction time"
    : null;

  return { text: parts.join(" · "), caution };
}

export function PredictSheet({
  fields,
  values,
  onChange,
  targetName,
  taskType,
  predicted,
  stale,
  summaryFor,
  valuesFor,
  descriptionFor,
  leakageFor,
}: PredictSheetProps) {
  const [focused, setFocused] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // How many data columns are currently clipped off the right edge, and whether the
  // sheet is still at its start position (the cue only makes sense before scrolling).
  const [hiddenCount, setHiddenCount] = useState(0);
  const [atStart, setAtStart] = useState(true);

  // Measure rather than count: how many columns are hidden depends on the window width,
  // so `fields.length` would be wrong in both directions. A header cell counts as hidden
  // when its left edge sits past the visible area — using the left edge means a column
  // only half in view is still "visible", which matches what the participant sees.
  const measure = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    setAtStart(el.scrollLeft <= 0);

    const headers = el.querySelectorAll<HTMLTableCellElement>("thead th:not(.predict-sheet-y)");
    const stickyY = el.querySelector<HTMLTableCellElement>("thead .predict-sheet-y");
    // The target column is pinned to the right edge, so it overlays the scroll area —
    // discount its width or every column beneath it would read as visible.
    const visibleRight = el.getBoundingClientRect().right - (stickyY?.offsetWidth ?? 0);
    let hidden = 0;
    headers.forEach((th) => {
      if (th.getBoundingClientRect().left >= visibleRight) hidden += 1;
    });
    setHiddenCount(hidden);
  }, []);

  useEffect(() => {
    measure();
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    // The workspace changes width with the chat panel and the viewport; re-measure so a
    // stale count never claims columns are hidden when they are not.
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [measure, fields.length]);

  const focusedField = fields.find((f) => f.key === focused) ?? null;
  const hint = focusedField
    ? hintFor(
        focusedField,
        summaryFor(focusedField.name),
        valuesFor(focusedField.name),
        descriptionFor(focusedField.key),
        leakageFor(focusedField.name),
      )
    : null;

  return (
    // Askable while "Click and ask" is armed, and never scraped. Both attributes are
    // required and orthogonal: the dropdowns, seeds and hint strip all render real
    // participant values, so data-no-chat-context keeps the subtree out of the screen
    // scrape, while data-ask-question opts the card back into point-and-ask with a
    // value-free sentence. pickAskTarget checks the declaration BEFORE the blocklist, so
    // the pick still lands here — and a declared question bypasses elementText entirely,
    // replacing the scrape rather than escaping the blocklist.
    //
    // Plain spread, not ExampleFrame's conditional one: sheetQuestion never returns null,
    // so there is no empty-attribute case to guard against.
    <div
      className="predict-sheet-card card"
      data-no-chat-context
      {...{ [ASK_QUESTION_ATTR]: sheetQuestion(taskType, targetName) }}
    >
      <div className="predict-sheet-scroll" ref={scrollRef} onScroll={measure}>
        <table className="predict-sheet">
          <thead>
            <tr>
              {fields.map((f) => {
                const leak = leakageFor(f.name);
                return (
                  <th key={f.key} scope="col" title={humanizeColumnName(f.name)}>
                    {leak && (
                      <span
                        className="predict-sheet-flag"
                        aria-label={`${f.name} — possible target leakage`}
                        title={
                          leak.grounded ||
                          leak.theorized ||
                          "May not be known at prediction time"
                        }
                      >
                        <Icon name="info" size={11} />
                      </span>
                    )}
                    {f.name}
                  </th>
                );
              })}
              <th scope="col" className="predict-sheet-y">
                {targetName}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr className="predict-sheet-row">
              {fields.map((f) => {
                const options = f.type === "numeric" ? [] : valuesFor(f.name);
                const current = values[f.key];
                return (
                  <td key={f.key} className="predict-sheet-cell">
                    {options.length > 0 ? (
                      <select
                        className="predict-cell-input"
                        aria-label={f.name}
                        value={current == null ? "" : String(current)}
                        onFocus={() => setFocused(f.key)}
                        onBlur={() => setFocused(null)}
                        onChange={(e) => onChange(f.key, e.target.value)}
                      >
                        {/* The stored value can sit outside the training domain (an
                            older session, or a hand-edited store). Keep it selectable
                            rather than silently snapping the cell to another value. */}
                        {current != null &&
                          current !== "" &&
                          !options.includes(String(current)) && (
                            <option value={String(current)}>{String(current)}</option>
                          )}
                        {options.map((v) => (
                          <option key={v} value={v}>
                            {v}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <input
                        className="predict-cell-input"
                        type={f.type === "numeric" ? "number" : "text"}
                        aria-label={f.name}
                        value={current == null ? "" : String(current)}
                        onFocus={() => setFocused(f.key)}
                        onBlur={() => setFocused(null)}
                        onChange={(e) => {
                          if (f.type === "numeric") {
                            onChange(f.key, e.target.value === "" ? "" : Number(e.target.value));
                          } else {
                            onChange(f.key, e.target.value);
                          }
                        }}
                      />
                    )}
                  </td>
                );
              })}
              <td className="predict-sheet-y predict-sheet-answer">
                {predicted == null ? (
                  <span className="predict-y-pending">?</span>
                ) : (
                  <span className={`predict-y-answer${stale ? " is-stale" : ""}`}>
                    {predicted}
                  </span>
                )}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      <div className={`predict-hint-strip${hint?.caution ? " is-caution" : ""}`}>
        {hint && focusedField ? (
          <>
            <span className="predict-hint-col mono">{focusedField.name}</span>
            <span>{hint.text}</span>
            {hint.caution && (
              <span className="predict-hint-caution">⚠ {hint.caution}</span>
            )}
          </>
        ) : (
          <span>
            Click any cell to edit it — what that column looks like in your data shows here.
          </span>
        )}
        {/* The overflow cue lives at the end of the hint strip, not floating over the
            header: a pill parked on the header row covers the very column names it is
            advertising. Hidden from assistive tech on purpose — every column is already
            reachable by tab and exposed as a header, so "12 more" is noise there. */}
        {atStart && hiddenCount > 0 && (
          <span className="predict-scroll-cue" aria-hidden="true">
            … {hiddenCount} more columns →
          </span>
        )}
      </div>
    </div>
  );
}
