/**
 * Full-dataset histogram hook for a single numeric column. Fetches the WEKA
 * histogram (binned counts over the WHOLE dataset) so the column card can draw a
 * real distribution instead of binning the 10-row preview.
 *
 * Enabled only for a real, WEKA-backed dataset (`datasetId` present) AND a numeric
 * column — mock fixtures and categorical columns skip the fetch and fall back to
 * the preview-derived path. Cached per (datasetId, attribute, bins); a failed
 * fetch never breaks the card (the finding still renders), so `retry: false`.
 */
import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import { getDatasetHistogram, type HistogramResponse } from "@/api/datasets";

import { CARD_BINS } from "./explore-stats";

export function useColumnHistogram(
  datasetId: string | undefined,
  attribute: string,
  enabled: boolean,
  bins: number = CARD_BINS,
  /** Optional sub-range to bin over — a clipped view is a DIFFERENT cache entry. */
  range?: { lo: number; hi: number },
): UseQueryResult<HistogramResponse, Error> {
  return useQuery<HistogramResponse, Error>({
    // The range is part of the key: without it a clipped fetch would collide with the
    // full-range one and serve the wrong bins from cache.
    queryKey: ["histogram", datasetId ?? "none", attribute, bins, range?.lo ?? null, range?.hi ?? null],
    queryFn: () => getDatasetHistogram(datasetId as string, attribute, bins, range),
    enabled: enabled && !!datasetId && attribute.length > 0,
    staleTime: Infinity,
    retry: false,
  });
}
