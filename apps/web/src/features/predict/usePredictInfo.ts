/**
 * Predict sheet field info. Supplies the four things a cell needs, all from REAL
 * sources — no mock fixtures:
 *
 *  - `summaryFor(name)` → the WEKA per-attribute summary (nominalCounts / numeric
 *    stats over the whole training set), fetched from the dataset profile and keyed
 *    by column name. Drives the hint strip and the numeric ranges.
 *  - `valuesFor(name)` → the column's nominal value set, most-common first. This is
 *    the training domain itself, so it is what the sheet's dropdowns offer.
 *  - `descriptionFor(fieldKey)` → the user-confirmed plain-language note from the
 *    Domain stage (`workflowStore.assumptions`, keyed by the composite `fileId:col`
 *    key — the same key PredictField uses). This is what the participant edited on
 *    the Domain cards, persisted in DomainSpecification.columns server-side.
 *  - `leakageFor(name)` → the Domain stage's target-leakage caution for a column, if
 *    it flagged one. Predict is exactly where this matters: a leaking column is one
 *    whose value would not actually be known at the moment you'd want a prediction,
 *    so the participant should see the flag while filling that cell in — not only
 *    back on /domain where it was raised.
 *
 * Both queries are keyed by datasetId with `staleTime: Infinity` (the profile is
 * immutable once uploaded and the domain spec changes only via the Domain stage), so
 * each fetches at most once per dataset.
 */
import { useQuery } from "@tanstack/react-query";

import { getDatasetProfile, nominalValueShares, type AttributeSummary } from "@/api/datasets";
import { getDomainSpecification } from "@/api/domainSpecifications";
import { useWorkflowStore } from "@/store/workflowStore";

/** The Domain stage's leakage caution for one column. */
export interface LeakageNote {
  /** Evidence found in the data dictionary or the values themselves; null if none. */
  grounded: string | null;
  /** The agent's reasoning for why this column may not exist at prediction time. */
  theorized: string;
}

export interface PredictInfo {
  /** WEKA summary for a column by its plain name, or undefined (mock / numeric-less). */
  summaryFor: (columnName: string) => AttributeSummary | undefined;
  /** The column's nominal values, most common first; [] for numeric/unknown columns. */
  valuesFor: (columnName: string) => string[];
  /** The user's Domain-stage note for a field (by composite `fileId:col` key), or "". */
  descriptionFor: (fieldKey: string) => string;
  /** The leakage caution for a column, or null when it was never flagged. */
  leakageFor: (columnName: string) => LeakageNote | null;
  /** True once seeds are trustworthy: the profile has loaded, or there is no real
   *  dataset (mock mode) so "" is the established seed. Gates the sheet's reconcile. */
  seedReady: boolean;
}

export function usePredictInfo(datasetId: string | null): PredictInfo {
  const assumptions = useWorkflowStore((s) => s.assumptions);

  const { data: profile, isSuccess } = useQuery({
    queryKey: ["dataset", "profile", datasetId ?? "none"],
    queryFn: () => getDatasetProfile(datasetId as string),
    enabled: Boolean(datasetId),
    staleTime: Infinity,
  });

  // Best-effort: a missing/404 domain spec (the participant skipped the stage, or an
  // older session) just means no cautions to show — never a blocked sheet.
  const { data: domainSpec } = useQuery({
    queryKey: ["domain-specification", datasetId ?? "none"],
    queryFn: () => getDomainSpecification(datasetId as string),
    enabled: Boolean(datasetId),
    staleTime: Infinity,
  });

  const byName = new Map<string, AttributeSummary>();
  for (const a of profile?.summary ?? []) {
    if (a && typeof a.name === "string") byName.set(a.name, a);
  }

  // The profile's `columns[].values` is the authoritative nominal domain; nominalCounts
  // gives the same set ordered by frequency, which is friendlier in a dropdown. Prefer
  // the ordered one and fall back to the declared set.
  const declaredValues = new Map<string, string[]>();
  for (const c of profile?.columns ?? []) {
    if (c.values && c.values.length > 0) declaredValues.set(c.name, c.values);
  }

  const leakage = new Map<string, LeakageNote>();
  for (const reason of domainSpec?.possibleLeakageReasons ?? []) {
    leakage.set(reason.column, {
      grounded: reason.grounded,
      theorized: reason.theorized,
    });
  }
  // A column can be flagged without a spelled-out reason; keep the flag either way.
  for (const column of domainSpec?.possibleLeakageColumns ?? []) {
    if (!leakage.has(column)) leakage.set(column, { grounded: null, theorized: "" });
  }

  return {
    // No datasetId → mock/fixture mode, where "" has always been the seed; treat as
    // ready so reconcile doesn't stall waiting for a profile that never loads.
    seedReady: !datasetId || isSuccess,
    summaryFor: (columnName) => byName.get(columnName),
    valuesFor: (columnName) => {
      const shares = nominalValueShares(byName.get(columnName));
      if (shares.length > 0) return shares.map((s) => s.value);
      return declaredValues.get(columnName) ?? [];
    },
    descriptionFor: (fieldKey) => {
      const notes = assumptions[fieldKey];
      const first = notes?.find((n) => n && n.trim());
      return first ? first.trim() : "";
    },
    leakageFor: (columnName) => leakage.get(columnName) ?? null,
  };
}
