/**
 * Domain specification API (plan 07, master §5.2, §8 Stage 2).
 *
 * Two surfaces:
 *  - `putDomainSpecification` persists the USER-CONFIRMED spec, versioned — the
 *    backend writes a new version on every save so edits can be reconstructed, and
 *    rejects (422) any column not in the real dataset schema.
 *  - `requestProblemSpecification` asks the Task Framing agent to PROPOSE a spec
 *    (target, task type, identifiers, leakage, business-language goal). The proposal
 *    is non-binding: the final target and task type stay user-confirmed.
 *
 * Hand-written like `datasetOrientations.ts` (the repo does not generate api.d.ts).
 */
import { ApiError, client } from "./client";
import type { BinStrategy } from "./types";

export interface DomainColumnSpec {
  name: string;
  description?: string;
  role: string; // feature | identifier | target | excluded
  typeOverride?: string;
  /** Refinements to `typeOverride` — see `TypeOverrideOptions`. Omitted when the user
   *  never touched them, which keeps the backend on its historical defaults. */
  bins?: number;
  binStrategy?: BinStrategy;
  binAuto?: boolean;
  mergeMin?: number;
}

/** One possibly-leaking column and why, split by provenance like `ColumnNarrativeView`:
 *  `grounded` (with `groundedSource`) is what the column's own values or the user's
 *  notes support (null when nothing is grounded); `theorized` is the model's inference
 *  about why it could leak (always present). Shown in the column detail modal. */
export interface LeakageReason {
  column: string;
  grounded: string | null;
  groundedSource: "dictionary" | "values" | null;
  theorized: string;
}

/** One excluded column and why — a single reason (no grounded/theorized split, since an
 *  exclusion is one judgement, not a fact plus an inference). Shown in the column modal. */
export interface ExclusionReason {
  column: string;
  reason: string;
}

/** Body of PUT /datasets/{id}/domain-specification. Every field is optional so the
 *  stage can persist incrementally; each save writes a new version. */
export interface DomainSpecificationPayload {
  studySessionId: string;
  taskAttemptId?: string;
  businessGoal?: string;
  taskType?: string | null;
  targetColumn?: string | null;
  excludedColumns?: string[];
  excludedReasons?: ExclusionReason[];
  possibleLeakageColumns?: string[];
  possibleLeakageReasons?: LeakageReason[];
  assumptions?: string[];
  columns?: DomainColumnSpec[];
  successPriority?: string | null;
  costlyFalsePositive?: boolean | null;
  costlyFalseNegative?: boolean | null;
}

/** Latest persisted snapshot returned by the PUT (the version just written). */
export interface DomainSpecification {
  datasetId: string;
  version: number;
  taskType: string | null;
  targetColumn: string | null;
  excludedColumns: string[];
  excludedReasons: ExclusionReason[];
  possibleLeakageColumns: string[];
  possibleLeakageReasons: LeakageReason[];
  assumptions: string[];
  businessGoal: string | null;
  columns: DomainColumnSpec[];
  successPriority: string | null;
  costlyFalsePositive: boolean | null;
  costlyFalseNegative: boolean | null;
}

/** The Task Framing agent's proposal (non-binding). */
export interface ProblemSpecification {
  businessGoal: string;
  taskType: "classification" | "regression";
  targetColumn: string | null;
  predictionUnit: string;
  positiveClass: string | null;
  successPriority: string;
  possibleLeakageColumns: string[];
  possibleLeakageReasons: LeakageReason[];
  assumptions: string[];
  clarificationRequired: boolean;
  clarificationQuestion: string | null;
}

/** Persist a new version of the user-confirmed domain specification. */
export async function putDomainSpecification(
  datasetId: string,
  payload: DomainSpecificationPayload,
): Promise<DomainSpecification> {
  return client.put<DomainSpecification>(
    `/datasets/${encodeURIComponent(datasetId)}/domain-specification`,
    payload,
  );
}

/** The latest persisted domain specification for a dataset, or null if the user
 *  never confirmed one — the read side of the PUT, used to restore the Domain
 *  stage's working state when the client's own copy was reset. */
export async function getDomainSpecification(
  datasetId: string,
): Promise<DomainSpecification | null> {
  try {
    return await client.get<DomainSpecification>(
      `/datasets/${encodeURIComponent(datasetId)}/domain-specification`,
    );
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}

/** Ask the Task Framing agent to propose a problem specification for a dataset. */
export async function requestProblemSpecification(input: {
  datasetId: string;
  studySessionId: string;
  taskAttemptId?: string;
  businessQuestion?: string;
  stage?: string;
}): Promise<ProblemSpecification> {
  return client.post<ProblemSpecification>("/problem-specifications", input);
}

/** The cached Task Framing recommendation for a dataset, or null if the agent
 *  hasn't run for it yet — lets the caller skip re-invoking the LLM. */
export async function getTaskFramingProposal(
  datasetId: string,
): Promise<ProblemSpecification | null> {
  try {
    return await client.get<ProblemSpecification>(
      `/datasets/${encodeURIComponent(datasetId)}/task-framing-proposal`,
    );
  } catch (err) {
    if (err instanceof ApiError && err.status === 404) return null;
    throw err;
  }
}
