/**
 * Rebuild the workflow store from the server after it was reset.
 *
 * The store is sessionStorage-backed working state, and ProjectGate clears it
 * whenever the persisted `projectId` differs from the project being opened (so
 * project A's files never leak into project B). That reset is right, but it left
 * the app inconsistent: the rail restored `maxStage` from the server while every
 * stage read its artefact ids from the now-empty store. Stage 4 in particular
 * rendered "Nothing to run yet" over a finished model, without making a single
 * API call — the run was in Postgres, only the id pointing at it was lost.
 *
 * This is the restore half of that reset. Postgres is the source of truth; the
 * workflow endpoint hands back the ids it already resolved (dataset, confirmed
 * plan, completed run) and the dataset profile + domain spec fill in the rest.
 *
 * Deliberately a plain async function, not a hook: it runs once at boot from
 * ProjectGate, reads and writes stores via `getState()`, and needs no React
 * context — which also makes it directly unit-testable.
 */
import { getColumnDescriptions } from "@/api/columnDescriptions";
import { getDatasetProfile, profileToParsedFile } from "@/api/datasets";
import { getDomainSpecification } from "@/api/domainSpecifications";
import { getWorkflow } from "@/api/sessions";
import type { TaskType, TypeOverrideOptions, WekaColumnType } from "@/api/types";
import { useWorkflowStore } from "@/store/workflowStore";

/**
 * The client-side file id for a rehydrated dataset.
 *
 * Deterministic on purpose. This id is the prefix of every composite `fileId:col`
 * key in the store (target, assumptions, type overrides, exclusions), so deriving
 * it from the dataset means a second rehydration reproduces identical keys.
 * `useUpload`'s `nextRealFileId()` is time-seeded and would not.
 */
export function rehydratedFileId(datasetId: string): string {
  return `rehydrated-${datasetId}`;
}

/** Restore the Domain stage's confirmed choices, re-keyed onto `fileId`. */
async function restoreDomainSpec(datasetId: string, fileId: string): Promise<void> {
  const spec = await getDomainSpecification(datasetId);
  if (!spec) return;

  const store = useWorkflowStore.getState();
  // The server stores plain column names; the store keys everything `fileId:col`.
  const keyOf = (col: string) => `${fileId}:${col}`;

  if (spec.taskType) store.setTaskType(spec.taskType as TaskType);
  if (spec.targetColumn) store.setTargetCol(keyOf(spec.targetColumn));
  if (spec.excludedColumns.length > 0) {
    store.setExcludedCols(spec.excludedColumns.map(keyOf));
  }

  const overrides: Record<string, WekaColumnType> = {};
  const overrideOptions: Record<string, TypeOverrideOptions> = {};
  for (const col of spec.columns ?? []) {
    if (col.typeOverride) {
      overrides[keyOf(col.name)] = col.typeOverride as WekaColumnType;
    }
    // Only carry refinements the user actually set — an empty object here would
    // pin defaults the backend is otherwise free to choose.
    const opts: TypeOverrideOptions = {};
    if (col.bins !== undefined) opts.bins = col.bins;
    if (col.binStrategy !== undefined) opts.binStrategy = col.binStrategy;
    if (col.binAuto !== undefined) opts.binAuto = col.binAuto;
    if (col.mergeMin !== undefined) opts.mergeMin = col.mergeMin;
    if (Object.keys(opts).length > 0) overrideOptions[keyOf(col.name)] = opts;
  }
  if (Object.keys(overrides).length > 0) store.setTypeOverrides(overrides);
  if (Object.keys(overrideOptions).length > 0) {
    store.setAllTypeOverrideOptions(overrideOptions);
  }

  // NOT restored from the spec: `assumptions`. The store keys them per column, but
  // `buildSnapshot` flattens them to one unkeyed list on save, so the column each
  // note belonged to is not recoverable from the spec. They come from the cached
  // per-column descriptions instead (see restoreColumnNotes), which are keyed.
}

/**
 * Restore the per-column notes the Domain stage shows on each column card.
 *
 * Sourced from the cached column-descriptions draft rather than the domain spec:
 * the spec flattens notes into an unkeyed list on save, whereas this endpoint
 * keeps them keyed by column name. Cached-only — it never re-invokes the agent.
 */
async function restoreColumnNotes(datasetId: string, fileId: string): Promise<void> {
  const cached = await getColumnDescriptions(datasetId);
  const descriptions = cached?.descriptions;
  if (!descriptions) return;

  const notes: Record<string, string[]> = {};
  for (const [name, text] of Object.entries(descriptions)) {
    // The store holds one description per column as a single-element array, and an
    // empty value must stay absent rather than round-tripping as [""].
    if (text && text.trim()) notes[`${fileId}:${name}`] = [text];
  }
  if (Object.keys(notes).length > 0) useWorkflowStore.getState().setAssumptions(notes);
}

/**
 * Rebuild `files` and the run/plan/domain ids for `studySessionId`.
 *
 * Resolves nothing and returns early when the session has no dataset yet (a
 * genuinely new project). Never throws for a missing artefact — a session that
 * only got as far as Upload rehydrates its dataset and stops.
 */
export async function rehydrateWorkflow(studySessionId: string): Promise<void> {
  const workflow = await getWorkflow(studySessionId);
  const { datasetId, experimentPlanId, modelRunId } = workflow;
  if (!datasetId) return; // nothing uploaded yet

  const profile = await getDatasetProfile(datasetId);
  // A dataset still uploading, or one whose WEKA registration failed, must not be
  // presented as usable — profileToParsedFile stamps status "parsed" regardless.
  if (profile.status !== "ready") return;

  const fileId = rehydratedFileId(datasetId);
  const store = useWorkflowStore.getState();
  // One real dataset per session (same invariant as useUpload), so replace wholesale.
  store.setFiles([{ ...profileToParsedFile(profile, fileId), status: "parsed" }]);

  if (experimentPlanId) store.setExperimentPlanId(experimentPlanId);
  if (modelRunId) {
    // With the run id back, useModelRun takes its resume branch and re-reads the
    // finished run instead of POSTing a new one — reopening never retrains.
    store.setRunId(modelRunId);
    store.setRunDone(true);
  }

  // Independent of each other; neither should delay the other.
  await Promise.all([
    restoreDomainSpec(datasetId, fileId),
    restoreColumnNotes(datasetId, fileId),
  ]);
}
