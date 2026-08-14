/**
 * Technical view — ported from the prototype's TechnicalView. A Pearson
 * correlation heatmap across the first six numeric columns, then an
 * ML-treatment table, then per-column box plots + a spread table. The
 * correlation grid leads because it is what the tab is named for — the
 * "how are the fields connected?" answer. Rendered as its own Explore
 * tab (the EDA checklist's "relationships" surface — the tab visit marks the
 * question answered), with a lead-in hint for users comfortable with stats.
 * The treatment table's heading carries an ⓘ that opens a plain-language
 * explainer (how to read the table, and how it feeds the "how are the fields
 * connected?" checklist question).
 */
import { useState } from "react";

import type { Fixture, PreviewRow } from "@/api/types";
import { Icon } from "@/components/Icon";
import { Modal } from "@/components/Modal";

import { BoxPlot } from "./BoxPlot";
import {
  fmtInt,
  fmtNum,
  heatDiagonalStyle,
  heatStyle,
  numericStats,
  pearson,
  type NumericStats,
  type TargetCtx,
} from "./explore-stats";

interface TreatmentRow {
  name: string;
  detected: string;
  treat: string;
}

interface NumColEntry {
  name: string;
  idx: number;
  stats: NumericStats;
}

interface TechnicalViewProps {
  fixture: Fixture;
  rows: PreviewRow[];
  targetCtx: TargetCtx;
}

export function TechnicalView({ fixture, rows, targetCtx }: TechnicalViewProps) {
  const cols = fixture.columns;
  const [treatmentInfoOpen, setTreatmentInfoOpen] = useState(false);
  const [spreadInfoOpen, setSpreadInfoOpen] = useState(false);
  const [corrInfoOpen, setCorrInfoOpen] = useState(false);
  const target = targetCtx.targetColName;

  // (a) ML-treatment table.
  const treatment: TreatmentRow[] = cols.map((c, i) => {
    const looksId = i === 0 && /(^|_)id$/i.test(c.name);
    const isTarget = targetCtx.targetColName === c.name;
    let detected: string;
    let treat: string;
    if (looksId) {
      detected = "ID / string";
      treat = "Dropped (not predictive)";
    } else if (c.type === "numeric") {
      detected = "numeric";
      treat = isTarget ? "Target candidate" : "Scaled, used as input column";
    } else if (c.type === "boolean") {
      detected = "binary";
      treat = isTarget ? "Target candidate" : "Used as input column";
    } else if (c.name === "plan_tier" && !isTarget) {
      detected = "categorical";
      treat = "Rare values grouped with closest tier, then one-hot encoded";
    } else {
      detected = "categorical";
      treat = isTarget ? "Target candidate" : "One-hot encoded";
    }
    return { name: c.name, detected, treat };
  });

  // (b) numeric spread + (c) correlation.
  const numCols: NumColEntry[] = [];
  cols.forEach((c, i) => {
    if (c.type !== "numeric") return;
    if (i === 0 && /(^|_)id$/i.test(c.name)) return;
    const stats = numericStats(rows.map((r) => r[i]));
    if (stats) {
      stats.label = c.name;
      numCols.push({ name: c.name, idx: i, stats });
    }
  });

  const corrCols = numCols.slice(0, 6);
  const series = corrCols.map((nc) =>
    rows.map((r) => Number(r[nc.idx])).filter((v) => !Number.isNaN(v)),
  );
  const minLen = series.reduce((m, s) => Math.min(m, s.length), Infinity);
  const aligned = series.map((s) => s.slice(0, minLen));

  return (
    <div className="xp-tech xp-tech-tab">
      <p className="xp-hint xp-tech-lead">
        A deeper statistical look — for users comfortable with stats.
      </p>
      <div className="xp-tech-body">
        {corrCols.length >= 2 && (
          <>
            <div className="xp-tech-head">
              <h3>Correlation between numeric columns</h3>
              <button
                className="info-chip"
                title="How to read this grid"
                aria-label="How to read this grid"
                onClick={() => setCorrInfoOpen(true)}
              >
                <Icon name="info" size={12} />
              </button>
            </div>
            {/* A grid of tiles rather than a ruled table — but it keeps table
                ARIA roles so screen readers still announce row and column.
                Colour encodes strength only; the minus sign carries direction. */}
            <div
              className="xp-heat"
              role="table"
              aria-label="Correlation between numeric columns"
              style={{
                gridTemplateColumns: `minmax(0, max-content) repeat(${corrCols.length}, minmax(0, 1fr))`,
              }}
            >
              <div role="row" style={{ display: "contents" }}>
                <div role="columnheader" />
                {corrCols.map((nc) => (
                  <div key={nc.name} role="columnheader" className="xp-heat-colhd">
                    {nc.name}
                  </div>
                ))}
              </div>
              {corrCols.map((rc, ri) => (
                <div key={rc.name} role="row" style={{ display: "contents" }}>
                  <div role="rowheader" className="xp-heat-rowhd">
                    {rc.name}
                  </div>
                  {corrCols.map((cc, ci) => {
                    const self = ri === ci;
                    const r = self ? 1 : pearson(aligned[ri], aligned[ci]);
                    return (
                      <div
                        key={cc.name}
                        role="cell"
                        className="xp-heat-cell"
                        title={
                          self
                            ? `${rc.name} compared with itself is always a perfect match`
                            : `${rc.name} × ${cc.name}: ${r.toFixed(2)}`
                        }
                        style={self ? heatDiagonalStyle() : heatStyle(r)}
                      >
                        {(r >= 0 ? "" : "-") + Math.abs(r).toFixed(2).replace(/^0/, "")}
                      </div>
                    );
                  })}
                </div>
              ))}
            </div>
            <div className="xp-heat-legend">
              <span>weak</span>
              <div className="xp-heat-legend-bar" aria-hidden="true">
                {Array.from({ length: 21 }, (_, k) => (
                  <div key={k} style={{ background: heatStyle(k / 20).background }} />
                ))}
              </div>
              <span>strong</span>
            </div>
          </>
        )}

        <div className="xp-tech-head">
          <h3>Columns &amp; how the system will treat them</h3>
          <button
            className="info-chip"
            title="How to read this table"
            aria-label="How to read this table"
            onClick={() => setTreatmentInfoOpen(true)}
          >
            <Icon name="info" size={12} />
          </button>
        </div>
        <table className="xp-tech-table">
          <thead>
            <tr>
              <th>Column</th>
              <th>Detected type</th>
              <th>How it’s used</th>
            </tr>
          </thead>
          <tbody>
            {treatment.map((t, i) => (
              <tr key={i}>
                <td>
                  <code>{t.name}</code>
                </td>
                <td>{t.detected}</td>
                <td>{t.treat}</td>
              </tr>
            ))}
          </tbody>
        </table>

        {numCols.length > 0 && (
          <>
            <div className="xp-tech-head">
              <h3>Spread &amp; outliers (box plots)</h3>
              <button
                className="info-chip"
                title="How to read these box plots"
                aria-label="How to read these box plots"
                onClick={() => setSpreadInfoOpen(true)}
              >
                <Icon name="info" size={12} />
              </button>
            </div>
            {numCols.map((nc) => (
              <div key={nc.name} className="xp-box-wrap">
                <div className="xp-box-name mono">{nc.name}</div>
                <BoxPlot stats={nc.stats} />
              </div>
            ))}
            <table className="xp-tech-table">
              <thead>
                <tr>
                  {["Column", "Min", "Q1", "Median", "Q3", "Max", "Outliers"].map((h, i) => (
                    <th key={i} className={i > 0 ? "xp-col-num" : ""}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {numCols.map((nc) => (
                  <tr key={nc.name}>
                    <td>
                      <code>{nc.name}</code>
                    </td>
                    <td className="xp-col-num">{fmtNum(nc.stats.min)}</td>
                    <td className="xp-col-num">{fmtNum(nc.stats.q1)}</td>
                    <td className="xp-col-num">{fmtNum(nc.stats.med)}</td>
                    <td className="xp-col-num">{fmtNum(nc.stats.q3)}</td>
                    <td className="xp-col-num">{fmtNum(nc.stats.max)}</td>
                    <td className="xp-col-num">{fmtInt(nc.stats.outliers)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}

      </div>

      {treatmentInfoOpen && (
        <Modal
          titleId="xp-treatment-info-title"
          title="How to read this table"
          onClose={() => setTreatmentInfoOpen(false)}
        >
          <div className="modal-body">
            <section>
              <div className="modal-eyebrow">What each row shows</div>
              <p>
                Each row is one column from your data. It has two labels.
              </p>
              <p>
                <strong>Detected type</strong> is the kind of value the system found in that column —
                a number, a yes/no, or a category (a fixed set of labels like “gold / silver /
                bronze”).
              </p>
              <p>
                <strong>How it’s used</strong> is the job that column is given when the system learns
                to make a guess about {target ? <code>{target}</code> : "your result"}.
              </p>
            </section>
            <section style={{ marginTop: 18 }}>
              <div className="modal-eyebrow">Input columns vs. dropped columns</div>
              <p>
                A column marked <strong>“used as an input column”</strong> is a clue: the system is allowed
                to read it when it makes its guess. A column marked <strong>“dropped”</strong> is set
                aside — it doesn’t help the guess (for example, an ID that is just a label for the
                row), so the system ignores it.
              </p>
              <p>
                So at a glance, this table tells you <strong>which columns are in play</strong> and
                which are not.
              </p>
            </section>
            <section style={{ marginTop: 18 }}>
              <div className="modal-eyebrow">How this answers “how are the columns connected?”</div>
              <p>
                Knowing a column is in play is only half the story. The next question is which of those
                columns actually have a say in {target ? <code>{target}</code> : "your result"}.
              </p>
              <p>
                For that, look at the <strong>correlation grid at the top of this tab</strong>. It
                shows which columns tend to <strong>rise and fall together</strong> with{" "}
                {target ? <code>{target}</code> : "your result"} — when one goes up, does the other
                tend to go up (or down) too? The columns that move with it most closely are your{" "}
                <strong>strongest predictors</strong>: the ones most worth trusting when you want to
                understand or guess the result.
              </p>
              <p className="small muted">
                A word of caution: two columns moving together doesn’t prove one causes the other. It’s
                a strong hint about where to look, not a final answer.
              </p>
            </section>
          </div>
        </Modal>
      )}

      {spreadInfoOpen && (
        <Modal
          titleId="xp-spread-info-title"
          title="How to read these box plots"
          onClose={() => setSpreadInfoOpen(false)}
        >
          <div className="modal-body">
            <section>
              <div className="modal-eyebrow">What a box plot shows</div>
              <p>
                Each box plot lines up the values in one number column from smallest to largest and
                marks where they sit.
              </p>
              <p>
                The <strong>box</strong> covers the middle half of your values — the most typical
                range. The <strong>line inside the box</strong> is the middle value (the “median”):
                half the rows fall below it, half above. The <strong>whiskers</strong> (the lines out
                each side) reach to the normal spread of the data, and any{" "}
                <strong>dots past the whiskers</strong> are outliers — values that sit unusually far
                from the rest.
              </p>
            </section>
            <section style={{ marginTop: 18 }}>
              <div className="modal-eyebrow">What the table columns mean</div>
              <p>
                The table underneath is the same information as numbers:
              </p>
              <ul>
                <li>
                  <strong>Min</strong> / <strong>Max</strong> — the smallest and largest value in the
                  column.
                </li>
                <li>
                  <strong>Median</strong> — the middle value, the one right in the centre when the
                  values are sorted.
                </li>
                <li>
                  <strong>Q1</strong> and <strong>Q3</strong> — the quarter and three-quarter marks.
                  A quarter of the rows are below Q1 and a quarter are above Q3, so the stretch from
                  Q1 to Q3 is that middle-half box.
                </li>
                <li>
                  <strong>Outliers</strong> — how many values land unusually far outside that normal
                  range.
                </li>
              </ul>
            </section>
            <section style={{ marginTop: 18 }}>
              <div className="modal-eyebrow">Why it’s worth a look</div>
              <p>
                A lopsided box or a long whisker tells you the values are bunched to one side. A
                handful of outliers can quietly drag an average around, and sometimes they’re just
                typos or bad readings worth fixing before the system learns from them.
              </p>
            </section>
          </div>
        </Modal>
      )}

      {corrInfoOpen && (
        <Modal
          titleId="xp-corr-info-title"
          title="How to read this grid"
          onClose={() => setCorrInfoOpen(false)}
        >
          <div className="modal-body">
            <section>
              <div className="modal-eyebrow">What this grid shows</div>
              <p>
                Each cell scores how strongly two number columns move together, on a scale from about{" "}
                <strong>−1 to +1</strong>:
              </p>
              <ul>
                <li>
                  Near <strong>+1</strong> — when one column goes up, the other tends to go up too.
                </li>
                <li>
                  Near <strong>−1</strong> — when one goes up, the other tends to go down.
                </li>
                <li>
                  Near <strong>0</strong> — no clear link; the two don’t really track each other.
                </li>
              </ul>
              <p>
                The diagonal is always <strong>1</strong> because every column matches itself
                perfectly.
              </p>
            </section>
            <section style={{ marginTop: 18 }}>
              <div className="modal-eyebrow">Reading the colours</div>
              <p>
                The colour saves you squinting at the numbers. <strong>Darker</strong> means a
                stronger relationship. <strong>Green</strong> means the two move the same way,{" "}
                <strong>red</strong> means they move in opposite ways, and <strong>pale</strong> cells
                have little or no relationship.
              </p>
            </section>
            <section style={{ marginTop: 18 }}>
              <div className="modal-eyebrow">How this answers “how are the fields connected?”</div>
              <p>
                Find the row (or column) for {target ? <code>{target}</code> : "the result you want to predict"}{" "}
                and scan along it. The <strong>darkest cells</strong> there are the columns that rise
                and fall most closely with {target ? <code>{target}</code> : "your result"} — those
                are your <strong>strongest candidate predictors</strong>, the ones most worth trusting
                when you want to understand or guess the result.
              </p>
            </section>
            <section style={{ marginTop: 18 }}>
              <div className="modal-eyebrow">A word of caution</div>
              <p>
                Two columns moving together doesn’t prove one <em>causes</em> the other — it’s a
                strong hint about where to look, not a final answer. And this grid only compares
                number columns, so it won’t say anything about yes/no or category columns.
              </p>
            </section>
          </div>
        </Modal>
      )}
    </div>
  );
}
