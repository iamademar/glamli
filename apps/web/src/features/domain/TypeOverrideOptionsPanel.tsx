/**
 * The "Your data" section plus the controls that refine a column's type override, shown in
 * the column detail modal under the Type dropdown.
 *
 * What "Your data" shows depends on what the cast actually does to the column:
 *  - **binned** / **categories** — a table of the groups or values the model will receive,
 *    because that is a list, not a picture (`BinPreviewTable` / `ValuePreviewTable`);
 *  - **plain numeric** — exact summary stats, since the column isn't transformed at all and
 *    there is nothing to preview.
 *
 * Every claim the panel makes is either exact (computed here and reproducible by WEKA),
 * explicitly labelled an estimate, or absent — see `binningFacts.ts` / `binPreview.ts` for
 * the computations and `StateNote` for the severity grammar.
 *
 * The WEKA constraints the controls encode (all verified against the bundled jar):
 *  - `supervised` takes NO bin count — passing `-B` fails with "Illegal options" — so the
 *    slider is hidden for it, and it needs a categorical target to learn cut points from.
 *  - `-O` (auto) optimises the count itself and ignores `-B`, so it is equal-width only.
 *  - Equal-frequency can return FEWER groups than requested on tie-heavy data, hence
 *    "up to N" and the dominant-value warning.
 *
 * Tiering: every tier sees the strategy control — it changes what the model learns, so it
 * isn't an advanced-only detail — but the *default* stays tier-specific (see
 * `defaultBinStrategy`). The merge threshold is likewise shown to every tier — it decides
 * which categories the model ever sees. What still varies is vocabulary: the plain register
 * reads "groups", advanced reads "bins" (the real WEKA term). The explanatory copy is
 * tier-varied rather than tier-gated — see `domainLabels.ts`.
 * TODO: move the remaining inline copy into that vocabulary layer — see docs/vocabulary.md,
 * which notes there is no i18n framework today.
 */
import {
  MAX_BINS,
  MIN_BINS,
  type BinStrategy,
  type TypeOverrideOptions,
} from "@/api/types";
import type { AttributeSummary } from "@/api/datasets";
import type { MlExpertise } from "@/api/auth";
import { useColumnHistogram } from "@/features/explore/useColumnHistogram";

import { buildBinPreview, buildValuePreview } from "./binPreview";
import {
  STRIP_BINS,
  clipRange,
  cumulativeShare,
  dominantValue,
  formatValue,
  isDegenerate,
  mergeOutcome,
  skewDirection,
} from "./binningFacts";
import { BinPreviewTable } from "./BinPreviewTable";
import { ValuePreviewTable } from "./ValuePreviewTable";
import { BINNED, DEFAULT_BINS, defaultBinStrategy } from "./columnTypes";
import { BINNING_PRIMER, tierOf } from "./domainLabels";
import { StateNote } from "./StateNote";
import { useDatasetSummary } from "./useDatasetSummary";

/** Fires the "most rows sit in the first groups" note (§5.5). */
const MASS_THRESHOLD = 0.6;

const STRATEGY_LABEL: Record<BinStrategy, string> = {
  width: "Equal-width ranges",
  freq: "Equal-size groups",
  supervised: "Guided by target",
};

/** "group" for the plain register, "bin" where the strategy control is visible. */
function groupWord(advanced: boolean): { one: string; many: string } {
  return advanced ? { one: "bin", many: "bins" } : { one: "group", many: "groups" };
}

interface Props {
  /** The column's effective type — its override if set, else its detected type. */
  effectiveType: string;
  /** The column's real detected WEKA type; the categories guardrail is numeric-only. */
  detectedType?: string;
  columnKey: string;
  columnName: string;
  options?: TypeOverrideOptions;
  onChange: (key: string, patch: TypeOverrideOptions) => void;
  mlExpertise?: string;
  /** True when the task's target is categorical — required for supervised binning. */
  targetIsNominal: boolean;
  datasetId?: string;
}

export function TypeOverrideOptionsPanel({
  effectiveType,
  detectedType,
  columnKey,
  columnName,
  options,
  onChange,
  mlExpertise,
  targetIsNominal,
  datasetId,
}: Props) {
  const advanced = mlExpertise === "advanced";
  const tier = tierOf(mlExpertise);
  const isBinned = effectiveType === BINNED;
  const isCategories = effectiveType === "nominal" && detectedType === "numeric";
  const isNumeric = effectiveType === "numeric";

  const bins = options?.bins ?? DEFAULT_BINS;
  const strategy = options?.binStrategy ?? defaultBinStrategy(mlExpertise);
  const binAuto = (options?.binAuto ?? false) && strategy === "width";
  const mergeMin = options?.mergeMin ?? 0;

  const summaryQuery = useDatasetSummary(datasetId);
  const summary: AttributeSummary | undefined = summaryQuery.data?.[columnName];

  // Clipped to the Tukey fences so a long outlier tail doesn't swallow the resolution:
  // binning the full range would leave only a handful of real measurements across the part
  // that matters (measured: 7 of 100 on a realistic skewed column). Still needed after the
  // density stripe was removed — the binned table's equal-frequency estimates and the
  // `cumulativeShare` note both read these bins.
  const clip = clipRange(summary);
  // One fetch per column per modal open, at a fixed resolution, so the bin slider never
  // triggers a refetch — the estimates recompute client-side.
  const histogramQuery = useColumnHistogram(
    datasetId,
    columnName,
    !!datasetId && !summaryQuery.isLoading,
    STRIP_BINS,
    clip ? { lo: clip.lo, hi: clip.hi } : undefined,
  );

  const histBins = histogramQuery.data?.bins ?? [];
  // While the summary is in flight the histogram query is disabled, and a disabled query
  // reports isLoading=false — without the first clause the section would flash "unavailable"
  // before the real fetch even starts.
  const loading =
    summaryQuery.isLoading ||
    histogramQuery.isLoading ||
    (!!datasetId && histogramQuery.isPending && !histogramQuery.isError);
  // A terminal failure or a mock-fixture session: say so rather than draw nothing.
  const unavailable = !datasetId || (!loading && histBins.length === 0);

  if (!isBinned && !isCategories && !isNumeric) return null;

  // A constant or all-missing column can't be grouped at all — replace the whole section
  // with the explanation, and hide controls that would imply otherwise.
  if (isDegenerate(summary)) {
    return (
      <>
        <div className="dom-detail-fieldlabel">Your data</div>
        <StateNote severity="danger">
          Every row has the same value, so grouping adds nothing. Consider excluding this
          column instead.
        </StateNote>
      </>
    );
  }

  if (isCategories) {
    // The categories table reads per-value counts off the SUMMARY (a cheap DB read); it
    // never touches the histogram. So it must not wait on, or be blocked by, that separate
    // WEKA round-trip — gating it on `loading`/`unavailable` above suppressed the table on
    // datasets where the histogram simply isn't applicable.
    return (
      <CategoriesSection
        columnKey={columnKey}
        summary={summary}
        mergeMin={mergeMin}
        onChange={onChange}
        loading={summaryQuery.isLoading}
        unavailable={!datasetId}
        columnName={columnName}
      />
    );
  }

  const rows = summary?.count;
  const stripCaption = typeof rows === "number" ? `${rows.toLocaleString("en-NZ")} rows` : "";

  // A plain numeric column isn't transformed at all — the model reads the raw values — so
  // there are no groups to list. The exact stats say everything a chart would have, and
  // said it more precisely (the density stripe that used to sit here restated the median
  // and the range that `NumericStats` already gives).
  if (isNumeric) {
    const skew = skewDirection(summary);
    return (
      <>
        <div className="dom-detail-fieldlabel">
          Your data{stripCaption ? ` · ${stripCaption}` : ""}
        </div>
        {loading ? (
          <div className="dom-strip-skeleton" aria-hidden="true" />
        ) : unavailable ? (
          <div className="dom-strip-placeholder">Preview unavailable for this dataset.</div>
        ) : (
          <>
            <NumericStats summary={summary} />
            {skew && (
              <p className="dom-strip-note">
                Most rows cluster near{" "}
                <span className="mono">{formatValue(summary?.numeric?.median ?? 0)}</span>, with
                a long tail of {skew === "right" ? "larger" : "smaller"} values.
              </p>
            )}
          </>
        )}
      </>
    );
  }

  return (
    <BinnedSection
      columnKey={columnKey}
      bins={bins}
      strategy={strategy}
      binAuto={binAuto}
      onChange={onChange}
      advanced={advanced}
      targetIsNominal={targetIsNominal}
      summary={summary}
      histBins={histBins}
      loading={loading}
      columnName={columnName}
      datasetId={datasetId}
      tier={tier}
    />
  );
}

function NumericStats({ summary }: { summary?: AttributeSummary }) {
  const n = summary?.numeric;
  if (!n || typeof n.min !== "number") return null;
  const cells: [string, number | undefined][] = [
    ["min", n.min],
    ["median", n.median],
    ["mean", n.mean],
    ["max", n.max],
  ];
  return (
    <div className="dom-strip-stats mono">
      {cells.map(([label, value]) =>
        typeof value === "number" ? (
          <span key={label}>
            {label} <b>{formatValue(value)}</b>
          </span>
        ) : null,
      )}
    </div>
  );
}

function BinnedSection({
  columnKey,
  columnName,
  datasetId,
  bins,
  strategy,
  binAuto,
  onChange,
  advanced,
  targetIsNominal,
  summary,
  histBins,
  loading,
  tier,
}: {
  columnKey: string;
  columnName: string;
  datasetId?: string;
  bins: number;
  strategy: BinStrategy;
  binAuto: boolean;
  onChange: (key: string, patch: TypeOverrideOptions) => void;
  advanced: boolean;
  targetIsNominal: boolean;
  summary?: AttributeSummary;
  histBins: { lo?: number; hi?: number; count: number }[];
  loading: boolean;
  tier: MlExpertise;
}) {
  const word = groupWord(advanced);
  // supervised has no bin count at all; -O picks the count itself.
  const countApplies = strategy !== "supervised" && !binAuto;
  const strategies: BinStrategy[] = targetIsNominal
    ? ["width", "freq", "supervised"]
    : ["width", "freq"];

  // Equal-width is the one strategy whose groups WEKA will reproduce exactly, so its table
  // shows REAL counts: ask for a histogram with one bin per group over the column's full
  // range and the counts come back from WEKA itself. Skipped for every other strategy,
  // where a precise count would be a fabrication. Keyed by bin count, so dragging the slider
  // re-fetches once per position and is cached thereafter.
  const exactCountsQuery = useColumnHistogram(
    datasetId,
    columnName,
    !!datasetId && strategy === "width" && !binAuto,
    bins,
  );

  // Whether the groups CAN be listed at all. supervised/auto derive their cut points (and
  // count) at train time, so there is nothing to show and no failure to report.
  const listable = !binAuto && strategy !== "supervised";

  const preview = buildBinPreview({
    strategy,
    bins,
    summary,
    auto: binAuto,
    exactCounts: exactCountsQuery.data?.bins,
    stripBins: histBins,
  });

  // Only rendered when there's no table to show — the table carries its own exact/estimate
  // footnote, so the width/freq cases would just be saying it twice.
  const caption = binAuto
    ? `WEKA picks the number of ${word.many} from the data when the model trains, so they can't be listed here.`
    : `This strategy cuts where the target's mix actually changes, so the ${word.one} edges depend on the target column as well as this one and only exist once the model trains. That's why there's no table here and no count to set: WEKA may find many splits or just a few. If it finds none, the column becomes a single ${word.one} and stops affecting the prediction.`;

  // Note precedence: danger > warn > info. Only one shows.
  const dominant =
    strategy !== "width" && !binAuto ? dominantValue(summary, bins) : null;
  const lowCardinality =
    typeof summary?.distinct === "number" && summary.distinct <= bins ? summary.distinct : null;
  const massShare =
    strategy === "width" && !binAuto && histBins.length
      ? cumulativeShare(histBins, 2 / bins)
      : 0;

  return (
    <>
      {/* Controls first, then the result: pick a strategy and a count, and the table below
          shows the groups that produces. The primer explains the concept before either. */}
      <p className="dom-detail-primer-text">{BINNING_PRIMER[tier]}</p>

      {/* Shown at every tier. The strategy changes what the model actually learns, so it
          isn't an advanced-only detail — only the *default* stays tier-specific (see
          `defaultBinStrategy`: the plain register starts on the safer equal-size). */}
      <div className="dom-detail-fieldlabel">Strategy</div>
      <div className="dom-opt-row">
        <div className="dom-opt-seg" role="group" aria-label={`How ${word.many} are cut`}>
          {strategies.map((s) => (
            <button
              key={s}
              type="button"
              className={"dom-opt-segbtn" + (strategy === s ? " is-on" : "")}
              aria-pressed={strategy === s}
              onClick={() => onChange(columnKey, { binStrategy: s })}
            >
              {STRATEGY_LABEL[s]}
            </button>
          ))}
        </div>
      </div>

      <div className="dom-detail-fieldlabel">Binning</div>
      {countApplies && (
        <div className="dom-opt-row">
          <label className="dom-opt-label" htmlFor={`bins-${columnKey}`}>
            Number of {word.many}
          </label>
          <input
            id={`bins-${columnKey}`}
            className="dom-opt-slider"
            type="range"
            min={MIN_BINS}
            max={MAX_BINS}
            step={1}
            value={bins}
            aria-label={`Number of ${word.many}`}
            onChange={(e) => onChange(columnKey, { bins: Number(e.target.value) })}
          />
          <span className="dom-opt-value">{bins}</span>
        </div>
      )}

      {strategy === "width" && (
        <label className="dom-opt-check">
          <input
            type="checkbox"
            checked={binAuto}
            onChange={(e) => onChange(columnKey, { binAuto: e.target.checked })}
          />
          <span>Let the system pick the number of {word.many}</span>
        </label>
      )}

      <div className="dom-detail-fieldlabel">
        Your data · {word.many} the model will see
      </div>
      {/* Order matters: "WEKA decides at train time" is a FACT about the strategy and must
          not be reported as a failed fetch, so it's checked before `unavailable`. */}
      {listable ? (
        loading || exactCountsQuery.isLoading ? (
          <div className="dom-strip-skeleton" aria-hidden="true" />
        ) : preview ? (
          <BinPreviewTable preview={preview} word={word} columnName={columnName} />
        ) : (
          // The data needed to list the groups honestly didn't load — say so rather than
          // showing an empty table or inventing rows.
          <div className="dom-strip-placeholder">Preview unavailable for this dataset.</div>
        )
      ) : (
        <p className="dom-opt-caption mono">{caption}</p>
      )}

      {lowCardinality !== null ? (
        <StateNote severity="warn">
          This column only has {lowCardinality} different values; grouping into {bins} adds
          little.
        </StateNote>
      ) : dominant ? (
        <StateNote severity="warn">
          Many rows share the value <b className="mono">{dominant.value}</b>, so WEKA may
          return fewer {word.many} than requested.
        </StateNote>
      ) : massShare >= MASS_THRESHOLD ? (
        <StateNote severity="info">
          About {Math.min(9, Math.round(massShare * 10))} in 10 rows fall in the first two{" "}
          {word.many}. Equal-size grouping would spread them more evenly.
        </StateNote>
      ) : null}
    </>
  );
}

function CategoriesSection({
  columnKey,
  summary,
  mergeMin,
  onChange,
  loading,
  unavailable,
  columnName,
}: {
  columnKey: string;
  summary?: AttributeSummary;
  mergeMin: number;
  onChange: (key: string, patch: TypeOverrideOptions) => void;
  loading: boolean;
  unavailable: boolean;
  columnName: string;
}) {
  const outcome = mergeOutcome(summary, mergeMin);
  const distinct = summary?.distinct;
  const preview = buildValuePreview({ summary, mergeMin });

  return (
    <>
      {/* Shown at every tier: merging changes which categories the model ever sees, so it
          isn't an advanced-only detail — same reasoning as the Strategy control. */}
      <div className="dom-detail-fieldlabel">Merging</div>
      <div className="dom-opt-row">
        <label className="dom-opt-label dom-opt-label-wide" htmlFor={`merge-${columnKey}`}>
          Merge values seen in fewer than
        </label>
        <input
          id={`merge-${columnKey}`}
          className="dom-opt-slider"
          type="range"
          min={0}
          max={200}
          step={5}
          value={mergeMin}
          aria-label="Merge values seen in fewer than"
          onChange={(e) => onChange(columnKey, { mergeMin: Number(e.target.value) })}
        />
        <span className="dom-opt-value dom-opt-value-wide">
          {mergeMin === 0 ? "off" : `${mergeMin} rows`}
        </span>
      </div>
      <p className="dom-opt-caption mono">{mergeCaption(outcome, mergeMin, distinct)}</p>

      {/* Controls first, then the result they produce — same order as the binned section. */}
      <div className="dom-detail-fieldlabel">Your data · values the model will see</div>
      {loading ? (
        <div className="dom-strip-skeleton" aria-hidden="true" />
      ) : unavailable || !preview ? (
        <div className="dom-strip-placeholder">Preview unavailable for this dataset.</div>
      ) : (
        <ValuePreviewTable preview={preview} merging={mergeMin > 0} columnName={columnName} />
      )}

      <StateNote severity="danger">
        A value the model never saw during training can&apos;t be predicted on.
      </StateNote>
    </>
  );
}

function mergeCaption(
  outcome: ReturnType<typeof mergeOutcome>,
  threshold: number,
  distinct?: number,
): string {
  if (threshold === 0) {
    return distinct !== undefined
      ? `All ${distinct} values stay as their own category.`
      : "Every value stays as its own category.";
  }
  // No per-value counts (a dataset profiled before they were recorded): describe the rule
  // rather than assert a count we can't compute.
  if (!outcome) {
    return `Values appearing in fewer than ${threshold} rows merge into one "other" category.`;
  }
  if (outcome.merged === 0) {
    return `No values fall below ${threshold} rows; all ${outcome.distinct} stay as their own category.`;
  }
  const about = outcome.exact ? "" : "about ";
  return `${capitalize(about)}${outcome.merged} of ${outcome.distinct} values appear in fewer than ${threshold} rows. They'd merge into one "other" category, leaving ${outcome.remaining} categories the model learns from.`;
}

function capitalize(s: string): string {
  return s ? s[0].toUpperCase() + s.slice(1) : s;
}

export type { Props as TypeOverrideOptionsPanelProps };
