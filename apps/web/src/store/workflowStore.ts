/**
 * The workflow store — editable working state for the five-stage flow.
 *
 * This is the client-side UI state the user types/picks (assumptions, target,
 * task type, predict inputs, etc.) plus the file/merge set the mock backend
 * fills in. It replaces the prototype's single `glamli_v3_state` sessionStorage
 * blob and `window.Store`. Persisted (per-store) to sessionStorage so a dev
 * refresh keeps progress; this persist layer is removed when the real backend's
 * session-resume (plan 03) is wired.
 *
 * The derived `schema` is NOT stored — read it via `useSchema()` which memoizes
 * mergedSchema(files, merges, typeOverrides).
 */
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import type {
  MergeResult,
  ParsedFile,
  PredictResult,
  RunStatus,
  TaskType,
  TestCase,
  TypeOverrideOptions,
  WekaColumnType,
} from "@/api/types";
import { INITIAL_TEST_CASES } from "@/mocks/fixtures";

export type ThemeName = "light" | "dark";
export type DensityName = "comfortable" | "compact";
export type AccentName = "sage" | "clay" | "slate" | "plum";

export interface Tweaks {
  theme: ThemeName;
  density: DensityName;
  accent: AccentName;
}

export const TWEAK_DEFAULTS: Tweaks = { theme: "light", density: "comfortable", accent: "sage" };

interface WorkflowState {
  // Which project this persisted working state belongs to. ProjectGate resets
  // the store when the route's project differs, so a sessionStorage blob from
  // project A never leaks files/progress into project B.
  projectId: string | null;

  // Files + merges (filled by the mock upload backend).
  files: ParsedFile[];
  merges: MergeResult[];
  mergeRevision: number;
  mergeRevisionAtDomainEntry: number;

  // Editable domain working state.
  assumptions: Record<string, string[]>;
  typeOverrides: Record<string, WekaColumnType>;
  /** Per-column refinements to the type override (bin count/strategy, rare-value merge),
   *  keyed by the same composite `fileId:col` key as `typeOverrides`. */
  typeOverrideOptions: Record<string, TypeOverrideOptions>;
  /** Composite keys (`fileId:col`) the user chose to keep OUT of the model. Persisted to
   *  the domain spec as `role: "excluded"`; the executor turns them into a WEKA Remove
   *  filter and the Predict form hides them. */
  excludedCols: string[];
  targetCol: string | null;
  taskType: TaskType | null;

  // Predict working state.
  predictInputs: Record<string, string | number>;
  predictResult: PredictResult | null;
  lastPredictedTargetKey: string | null;
  /** The leaderboard candidate chosen to predict with; null defaults to the run's selected model. */
  predictModelId: string | null;
  testCases: TestCase[];

  // Run flags + real model-run handoff (plan 09).
  runDone: boolean;
  hasTested: boolean;
  /** The confirmed experiment plan the Run stage executes (set on Setup confirm). */
  experimentPlanId: string | null;
  /** The active/last model run id — lets the Run stage resume after a refresh. */
  runId: string | null;
  runStatus: RunStatus | null;

  // Navigation progress + appearance.
  maxStage: number;
  tweaks: Tweaks;

  // Actions
  setProjectId: (id: string | null) => void;
  setFiles: (files: ParsedFile[]) => void;
  setMerges: (merges: MergeResult[]) => void;
  bumpMergeRevision: () => void;
  setAssumptions: (next: Record<string, string[]>) => void;
  setTypeOverride: (key: string, type: WekaColumnType) => void;
  setTypeOverrides: (next: Record<string, WekaColumnType>) => void;
  /** Merge a partial patch into one column's override options. */
  setTypeOverrideOptions: (key: string, patch: TypeOverrideOptions) => void;
  setAllTypeOverrideOptions: (next: Record<string, TypeOverrideOptions>) => void;
  /** Toggle one column's excluded-from-model state (composite key). */
  setExcludedCol: (key: string, excluded: boolean) => void;
  setExcludedCols: (next: string[]) => void;
  setTargetCol: (key: string | null) => void;
  setTaskType: (t: TaskType | null) => void;
  setPredictInputs: (next: Record<string, string | number>) => void;
  setPredictResult: (r: PredictResult | null) => void;
  setLastPredictedTargetKey: (key: string | null) => void;
  setPredictModelId: (id: string | null) => void;
  setRunDone: (v: boolean) => void;
  setHasTested: (v: boolean) => void;
  setExperimentPlanId: (id: string | null) => void;
  setRunId: (id: string | null) => void;
  setRunStatus: (s: RunStatus | null) => void;
  reachStage: (n: number) => void;
  setTweak: <K extends keyof Tweaks>(key: K, value: Tweaks[K]) => void;
  /** Replace the whole working state (dev-only demo presets). */
  applyDemoState: (partial: Partial<WorkflowState>) => void;
  reset: () => void;
}

const INITIAL: Pick<
  WorkflowState,
  | "projectId"
  | "files"
  | "merges"
  | "mergeRevision"
  | "mergeRevisionAtDomainEntry"
  | "assumptions"
  | "typeOverrides"
  | "typeOverrideOptions"
  | "excludedCols"
  | "targetCol"
  | "taskType"
  | "predictInputs"
  | "predictResult"
  | "lastPredictedTargetKey"
  | "predictModelId"
  | "testCases"
  | "runDone"
  | "hasTested"
  | "experimentPlanId"
  | "runId"
  | "runStatus"
  | "maxStage"
  | "tweaks"
> = {
  projectId: null,
  files: [],
  merges: [],
  mergeRevision: 0,
  mergeRevisionAtDomainEntry: 0,
  assumptions: {},
  typeOverrides: {},
  typeOverrideOptions: {},
  excludedCols: [],
  targetCol: null,
  taskType: null,
  predictInputs: {},
  predictResult: null,
  lastPredictedTargetKey: null,
  predictModelId: null,
  testCases: INITIAL_TEST_CASES.map((tc) => ({ ...tc, predicted: null, confidence: null })),
  runDone: false,
  hasTested: false,
  experimentPlanId: null,
  runId: null,
  runStatus: null,
  maxStage: 1,
  tweaks: TWEAK_DEFAULTS,
};

export const useWorkflowStore = create<WorkflowState>()(
  persist(
    (set) => ({
      ...INITIAL,

      setProjectId: (projectId) => set({ projectId }),
      setFiles: (files) => set({ files }),
      setMerges: (merges) => set({ merges }),
      bumpMergeRevision: () => set((s) => ({ mergeRevision: s.mergeRevision + 1 })),
      setAssumptions: (assumptions) => set({ assumptions }),
      setTypeOverride: (key, type) =>
        set((s) => ({ typeOverrides: { ...s.typeOverrides, [key]: type } })),
      setTypeOverrides: (typeOverrides) => set({ typeOverrides }),
      setAllTypeOverrideOptions: (typeOverrideOptions) => set({ typeOverrideOptions }),
      setTypeOverrideOptions: (key, patch) =>
        set((s) => ({
          typeOverrideOptions: {
            ...s.typeOverrideOptions,
            [key]: { ...s.typeOverrideOptions[key], ...patch },
          },
        })),
      setExcludedCol: (key, excluded) =>
        set((s) => ({
          excludedCols: excluded
            ? s.excludedCols.includes(key)
              ? s.excludedCols
              : [...s.excludedCols, key]
            : s.excludedCols.filter((k) => k !== key),
        })),
      setExcludedCols: (excludedCols) => set({ excludedCols }),
      setTargetCol: (targetCol) => set({ targetCol }),
      setTaskType: (taskType) => set({ taskType }),
      setPredictInputs: (predictInputs) => set({ predictInputs }),
      setPredictResult: (predictResult) => set({ predictResult }),
      setLastPredictedTargetKey: (lastPredictedTargetKey) => set({ lastPredictedTargetKey }),
      setPredictModelId: (predictModelId) => set({ predictModelId }),
      setRunDone: (runDone) => set({ runDone }),
      setHasTested: (hasTested) => set({ hasTested }),
      setExperimentPlanId: (experimentPlanId) => set({ experimentPlanId }),
      setRunId: (runId) => set({ runId }),
      setRunStatus: (runStatus) => set({ runStatus }),
      reachStage: (n) => set((s) => ({ maxStage: Math.max(s.maxStage, n) })),
      setTweak: (key, value) => set((s) => ({ tweaks: { ...s.tweaks, [key]: value } })),
      applyDemoState: (partial) => set(partial),
      reset: () => set({ ...INITIAL }),
    }),
    {
      name: "glamli_web_workflow",
      storage: createJSONStorage(() => sessionStorage),
      // Persist only durable working state, never transient flags/actions.
      partialize: (s) => ({
        projectId: s.projectId,
        files: s.files,
        merges: s.merges,
        mergeRevision: s.mergeRevision,
        mergeRevisionAtDomainEntry: s.mergeRevisionAtDomainEntry,
        assumptions: s.assumptions,
        typeOverrides: s.typeOverrides,
        typeOverrideOptions: s.typeOverrideOptions,
        excludedCols: s.excludedCols,
        targetCol: s.targetCol,
        taskType: s.taskType,
        predictInputs: s.predictInputs,
        predictResult: s.predictResult,
        lastPredictedTargetKey: s.lastPredictedTargetKey,
        predictModelId: s.predictModelId,
        testCases: s.testCases,
        runDone: s.runDone,
        hasTested: s.hasTested,
        experimentPlanId: s.experimentPlanId,
        runId: s.runId,
        runStatus: s.runStatus,
        maxStage: s.maxStage,
        tweaks: s.tweaks,
      }),
    },
  ),
);
