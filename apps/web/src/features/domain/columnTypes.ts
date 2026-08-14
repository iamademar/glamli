/**
 * Shared types + the WEKA-type human labels for the Domain chip-grid components.
 * `TYPE_LABELS` moved here from the old ColumnCard so the chip, target card, and
 * detail modal all render the same wording without importing each other.
 */
import type { BinStrategy, Column, TypeOverrideOptions, WekaColumnType } from "@/api/types";
import { DEFAULT_BINS } from "@/api/types";

// The flattened column DomainStage builds from the real file (see DomainStage.flatCols).
export interface DomainColumn extends Column {
  name: string;
  /** Composite `fileId:col` key — the store keys every per-column map by this. */
  key: string;
}

// Human labels for the WEKA-native types. `nominal_binned` is a Discretize cast
// (numeric → nominal ranges); the rest map 1:1 to a WEKA attribute type.
export const TYPE_LABELS: Record<string, string> = {
  numeric: "numeric",
  nominal: "nominal (categories)",
  nominal_binned: "nominal (binned)",
  string: "text",
  date: "date",
};

/** The column's effective type label — its override if set, else its detected type. */
export function typeLabel(col: DomainColumn, currentType?: WekaColumnType): string {
  return TYPE_LABELS[currentType ?? col.wekaType ?? col.type] ?? col.type;
}

/** The WEKA type string for a binned cast — not a real attribute type, so it isn't in
 *  `WekaColumnType`; it travels as the override target only. */
export const BINNED = "nominal_binned";

/**
 * The option fields to persist for a column, scoped to the override they configure.
 *
 * Binning fields belong only to a `nominal_binned` cast and `mergeMin` only to a plain
 * `nominal` one. Returning just the applicable subset means switching a column's type
 * cannot carry stale options forward — and never sends the backend a combination it
 * validates against (e.g. a binning strategy on a non-binned override).
 *
 * Undefined values are dropped so an untouched column persists no option keys at all,
 * which is what keeps the backend on its historical defaults.
 */
export function overrideOptionsFor(
  typeOverride: string | undefined,
  opts: TypeOverrideOptions | undefined,
): TypeOverrideOptions {
  if (!typeOverride || !opts) return {};
  const out: TypeOverrideOptions = {};
  if (typeOverride === BINNED) {
    if (opts.binStrategy !== undefined) out.binStrategy = opts.binStrategy;
    // The supervised discretiser derives the bin count from the target and rejects -B
    // outright, so neither the count nor the auto flag is meaningful (or legal) there.
    if (opts.binStrategy !== "supervised") {
      if (opts.bins !== undefined) out.bins = opts.bins;
      // -O is equal-width only; it is ignored (and hidden in the UI) for equal-frequency.
      if (opts.binAuto !== undefined && opts.binStrategy !== "freq") out.binAuto = opts.binAuto;
    }
  } else if (typeOverride === "nominal") {
    if (opts.mergeMin !== undefined) out.mergeMin = opts.mergeMin;
  }
  return out;
}

/**
 * The binning strategy in effect for a column, given the user's expertise tier.
 *
 * Beginner and intermediate users never see the strategy control, so they get equal-size
 * bins — the safer default for skewed, age-like columns, where equal-width can leave bins
 * nearly empty. Advanced users default to equal-width, matching WEKA's own default and
 * every spec saved before this control existed.
 */
export function defaultBinStrategy(mlExpertise?: string): BinStrategy {
  return mlExpertise === "advanced" ? "width" : "freq";
}

export { DEFAULT_BINS };
