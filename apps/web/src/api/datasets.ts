/**
 * Real dataset API (slice 05): upload a CSV/ARFF and get a WEKA-backed profile.
 *
 * The backend returns a shape deliberately close to `ParsedFile`; `profileToParsedFile`
 * maps it the rest of the way (columns, row-major preview already aligned). Upload
 * is multipart, so it bypasses the JSON-only `client` and uses `fetch` directly,
 * but mirrors ApiError handling.
 */
import { ApiError, client } from "./client";
import type { Column, ParsedFile, PreviewRow } from "./types";

/**
 * One attribute's full-dataset summary, passed through verbatim from
 * `weka_dataset_summary.attributes` (produced by the Java `EdaService.statsForAttribute`).
 * The real payload nests numeric stats under `numeric` and reports nominal frequencies
 * as an object map under `nominalCounts` (value → whole-dataset count) — not the
 * flat/`counts[]` shape an earlier draft of this type assumed. Consumers read
 * optionally and fall back to preview-derived stats for mock fixtures (no summary).
 */
export interface AttributeSummary {
  name: string;
  type?: string; // numeric | nominal | ...
  count?: number;
  missing?: number;
  distinct?: number;
  unique?: number;
  // Numeric stats (present for numeric attributes only).
  numeric?: {
    min?: number;
    max?: number;
    mean?: number;
    stdDev?: number;
    sum?: number;
    // Full-dataset quartiles + 1.5*IQR outlier count (added by EdaService).
    q1?: number;
    median?: number;
    q3?: number;
    outlierCount?: number;
  };
  // Nominal value frequencies over the whole dataset (present for nominal
  // attributes only): { "Month-to-month": 2210, "Two year": 1340, ... }.
  nominalCounts?: Record<string, number>;
  // Per-value frequencies for a NUMERIC attribute, most frequent first — the
  // numeric counterpart of `nominalCounts`, added for the /domain cast previews
  // (see EdaService.topValueCounts). Capped at the 200 most frequent values;
  // `valueCountsTruncated` marks that the cap bit, in which case `distinct` still
  // reports the true total. Absent on datasets profiled before this field existed,
  // so every consumer must treat it as optional.
  valueCounts?: Record<string, number>;
  valueCountsTruncated?: boolean;
  [key: string]: unknown;
}

/** One categorical value with its share of the (non-missing) dataset, sorted desc. */
export interface NominalValueShare {
  value: string;
  count: number;
  pct: number; // 0–100, share of the summed nominalCounts
}

/**
 * Normalize WEKA's `nominalCounts` object map into a percentage-ranked list for
 * display (most common first). Returns [] when the attribute has no counts (numeric,
 * or a mock fixture). `limit` caps the list; the caller decides how many to show.
 */
export function nominalValueShares(
  summary: AttributeSummary | undefined,
  limit = Infinity,
): NominalValueShare[] {
  const counts = summary?.nominalCounts;
  if (!counts) return [];
  const entries = Object.entries(counts);
  const total = entries.reduce((s, [, c]) => s + c, 0);
  if (total <= 0) return [];
  return entries
    .map(([value, count]) => ({ value, count, pct: (count / total) * 100 }))
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}

/** Wire shape of GET/POST dataset profile (mirrors DatasetProfileResponse). */
export interface DatasetProfile {
  id: string;
  status: "uploading" | "ready" | "failed";
  name: string;
  size: string;
  rows: number;
  cols: number;
  blurb: string;
  columns: Column[];
  preview: PreviewRow[];
  classAttribute: string | null;
  summary: AttributeSummary[] | null;
  error: string | null;
}

async function parseError(res: Response): Promise<never> {
  let detail = res.statusText;
  try {
    const body = await res.json();
    detail = body.detail ?? detail;
  } catch {
    /* non-JSON error body */
  }
  throw new ApiError(res.status, detail);
}

/**
 * Upload real file bytes for the given session; returns the WEKA profile.
 *
 * An optional `metadataFile` (a plain-text .txt/.md notes / data-dictionary file)
 * is sent in the same request; the backend stores it and feeds it as context to
 * the dataset-grounded LLM agents. Omitting it keeps the request byte-identical
 * to an upload with no metadata.
 */
export async function uploadDataset(
  studySessionId: string,
  file: File,
  metadataFile?: File | null,
): Promise<DatasetProfile> {
  const form = new FormData();
  form.append("studySessionId", studySessionId);
  form.append("file", file);
  if (metadataFile) form.append("metadataFile", metadataFile);
  // No explicit Content-Type — the browser sets the multipart boundary.
  const res = await fetch("/api/datasets/uploads", { method: "POST", body: form });
  if (!res.ok) return parseError(res);
  return (await res.json()) as DatasetProfile;
}

/** Rehydrate a previously-uploaded dataset's profile. */
export async function getDatasetProfile(datasetId: string): Promise<DatasetProfile> {
  const res = await fetch(`/api/datasets/${encodeURIComponent(datasetId)}/profile`);
  if (!res.ok) return parseError(res);
  return (await res.json()) as DatasetProfile;
}

// --- Full-dataset histogram (WEKA) --------------------------------------------

/**
 * One histogram bin. WEKA reports numeric bins as `{lo,hi,count}` and nominal
 * bins as `{value,count}`; the wire payload is permissive so both shapes fit.
 */
export interface HistogramBin {
  lo?: number;
  hi?: number;
  value?: string;
  count: number;
}

/** Wire shape of GET /datasets/{id}/histogram (mirrors HistogramResponse). */
export interface HistogramResponse {
  attribute: string;
  type: string; // numeric | nominal
  missing?: number | null;
  bins: HistogramBin[];
  // Present only when the request clipped to a sub-range (see getDatasetHistogram):
  // the range WEKA actually binned over, and the rows it left out on each side.
  rangeLo?: number | null;
  rangeHi?: number | null;
  belowCount?: number | null;
  aboveCount?: number | null;
}

/**
 * Full-dataset histogram for one attribute (bins computed by WEKA over all rows).
 *
 * `lo`/`hi` bin over a sub-range instead of the full min–max — the /domain density stripe
 * clips a heavy outlier tail so the bulk of the distribution stays legible. Rows outside
 * the range are excluded from the bins and reported as `belowCount`/`aboveCount`, never
 * folded into an edge bin. Pass both or neither (the API 422s otherwise).
 */
export async function getDatasetHistogram(
  datasetId: string,
  attribute: string,
  bins = 10,
  range?: { lo: number; hi: number },
): Promise<HistogramResponse> {
  const qs = new URLSearchParams({ attribute, bins: String(bins) });
  if (range) {
    qs.set("lo", String(range.lo));
    qs.set("hi", String(range.hi));
  }
  return client.get<HistogramResponse>(
    `/datasets/${encodeURIComponent(datasetId)}/histogram?${qs.toString()}`,
  );
}

// --- Data Preview row filter (WEKA SubsetByExpression) -------------------------

/** Operators the backend's expression builder accepts, gated by column type. */
export type FilterOperator =
  | "eq" | "neq" | "gt" | "gte" | "lt" | "lte" // numeric
  | "is" | "is_not" // categorical/boolean
  | "is_missing" | "not_missing"; // any type, no value

export type FilterMode = "all" | "any";

export interface FilterRule {
  column: string;
  operator: FilterOperator;
  value?: string | number;
}

/** Filtered cells can be null — WEKA reports missing values as null. */
export type FilteredCell = string | number | null;

/** Wire shape of POST /datasets/{id}/filter (mirrors DatasetFilterResponse). */
export interface DatasetFilterResult {
  matchCount: number;
  totalCount: number;
  /** True when matches exceed the limit: rows are a seed-stable sample, not first-N. */
  sampled: boolean;
  columns: Column[];
  rows: FilteredCell[][];
}

export const FILTER_RESULT_LIMIT = 50;

/** Filter the dataset's rows in WEKA; rules are structured, never a raw expression. */
export async function filterDatasetRows(
  datasetId: string,
  rules: FilterRule[],
  mode: FilterMode,
  limit: number = FILTER_RESULT_LIMIT,
): Promise<DatasetFilterResult> {
  return client.post<DatasetFilterResult>(
    `/datasets/${encodeURIComponent(datasetId)}/filter`,
    { rules, mode, limit },
  );
}

/**
 * Map a real profile onto an existing pending ParsedFile, preserving its client
 * `id` (so the in-flight parse/classify animation keeps tracking the same entry)
 * and recording the server `datasetId` for Explore.
 */
export function profileToParsedFile(p: DatasetProfile, clientId: string): ParsedFile {
  return {
    id: clientId,
    datasetId: p.id,
    name: p.name,
    size: p.size,
    rows: p.rows,
    cols: p.cols,
    blurb: p.blurb,
    columns: p.columns.map((c) => ({ ...c })),
    preview: p.preview.map((r) => r.slice()),
    status: "parsed",
  };
}
