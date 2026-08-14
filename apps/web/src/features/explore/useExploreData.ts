/**
 * Explore data hook. For a REAL uploaded dataset (the file in the workflow store
 * carries a `datasetId`), it fetches the WEKA-backed profile and renders the real
 * rows. For mock/fixture files it falls back to resolving the fixture by name and
 * synthesizing rows via the mock backend. Either way it surfaces loading / error /
 * not-found through TanStack Query so the view renders them with QueryBoundary.
 */
import { useQuery, type UseQueryResult } from "@tanstack/react-query";

import { getDatasetProfile, type AttributeSummary } from "@/api/datasets";
import type { Fixture, PreviewRow } from "@/api/types";
import { fetchExploreRows } from "@/api/mockBackend";
import { FILE_FIXTURES } from "@/mocks/fixtures";
import { useWorkflowStore } from "@/store/workflowStore";

import { buildQualityModel, type QualityModel } from "./explore-stats";

export interface ExploreData {
  fixture: Fixture;
  rows: PreviewRow[];
  quality: QualityModel;
  /** Full-dataset per-attribute summary (real uploads only; undefined for mocks). */
  summary?: AttributeSummary[];
}

function resolveFixtureByName(fileName: string): Fixture | undefined {
  return Object.values(FILE_FIXTURES).find((f) => f.name === fileName);
}

export function useExploreData(fileName: string): UseQueryResult<ExploreData, Error> {
  // Find the real dataset id for this file (if it was a WEKA-backed upload).
  const datasetId = useWorkflowStore((s) =>
    s.files.find((f) => f.name === fileName)?.datasetId,
  );

  return useQuery<ExploreData, Error>({
    // Key includes datasetId so a fixture vs real file with the same name differ.
    queryKey: ["explore", fileName, datasetId ?? "mock"],
    queryFn: async (): Promise<ExploreData> => {
      if (datasetId) {
        const profile = await getDatasetProfile(datasetId);
        // Project the profile into the Fixture shape the viewer expects.
        const fixture: Fixture = {
          name: profile.name,
          size: profile.size,
          rows: profile.rows,
          cols: profile.cols,
          blurb: profile.blurb,
          columns: profile.columns,
          preview: profile.preview,
        };
        const rows = profile.preview;
        if (!rows || rows.length === 0) {
          throw new Error("This dataset has no rows to preview — go back to Upload.");
        }
        // Pass the full-dataset WEKA summary so the Overview computes its stats over
        // the whole file, not the 10-row preview.
        const quality = buildQualityModel(fixture, rows, profile.summary);
        return { fixture, rows, quality, summary: profile.summary ?? undefined };
      }

      // Mock/fixture fallback.
      const fixture = resolveFixtureByName(fileName);
      if (!fixture) {
        throw new Error(
          "No file selected, or the dataset could not be loaded. Go back to Upload and choose a file.",
        );
      }
      const rows = await fetchExploreRows(fileName);
      if (!rows || rows.length === 0) {
        throw new Error("Couldn't load this file's data — go back to Upload.");
      }
      const quality = buildQualityModel(fixture, rows);
      return { fixture, rows, quality };
    },
    enabled: fileName.length > 0,
    staleTime: Infinity,
  });
}
