/**
 * Full-dataset per-attribute summary for the Domain stage, keyed by column name.
 *
 * The profile's `summary` is WEKA's per-attribute statistics computed over the WHOLE
 * dataset (count/missing/distinct, numeric min/max/mean/quartiles, and per-value
 * frequencies) — it is persisted as JSONB at upload time and served straight from the
 * database, so this is a cheap read rather than a WEKA round-trip.
 *
 * Deliberately NOT `useExploreData`: that hook is keyed by filename and bundles rows and
 * fixture fallbacks the column modal has no use for.
 *
 * A failed fetch never breaks the modal — every consumer treats the summary as optional
 * and degrades to a less specific claim, so `retry: false` and the error is swallowed.
 */
import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import { getDatasetProfile, type AttributeSummary } from "@/api/datasets";

export type SummaryByName = Record<string, AttributeSummary>;

export function useDatasetSummary(
  datasetId: string | undefined,
): UseQueryResult<SummaryByName, Error> {
  return useQuery<SummaryByName, Error>({
    queryKey: ["datasetSummary", datasetId ?? "none"],
    queryFn: async () => {
      const profile = await getDatasetProfile(datasetId as string);
      const byName: SummaryByName = {};
      for (const attr of profile.summary ?? []) {
        if (attr?.name) byName[attr.name] = attr;
      }
      return byName;
    },
    enabled: !!datasetId,
    staleTime: Infinity,
    retry: false,
  });
}
