/**
 * Stage 2 — Domain (plan 07, master §5.2, §8 Stage 2). Real-only: it drives off the
 * single real uploaded dataset (a real `datasetId`), persists every change to the
 * backend (versioned), and shows the Task Framing agent's proposal — the
 * business-language goal and any clarification question.
 *
 * The user confirms the meaningful decisions (task type, target): the agent proposes,
 * it does not decide. Sessions with no real upload show an upload-required state
 * (fixture-only demos don't reach a working Domain this slice).
 *
 * Column keys stay composite (`fileId:col`) so the shared schema and the downstream
 * stages keep working; `plainName` strips the prefix to the backend column name.
 */
import { useEffect, useMemo, useRef, useState } from "react";

import { useMe } from "@/app/RequireAuth";
import { Icon } from "@/components/Icon";
import type { MlExpertise } from "@/api/auth";
import type { TaskType, TypeOverrideOptions, WekaColumnType } from "@/api/types";
import type { DomainSpecificationPayload } from "@/api/domainSpecifications";
import { useStageTransition } from "@/features/workflow/useStageTransition";
import { useTelemetry } from "@/features/workflow/useTelemetry";
import { useUiStore } from "@/store/uiStore";
import { useWorkflowStore } from "@/store/workflowStore";

import { ColumnChipGrid } from "./ColumnChipGrid";
import { BINNED, defaultBinStrategy, overrideOptionsFor } from "./columnTypes";
import { useExploreColumnNarratives } from "@/features/explore/useExploreColumnNarratives";

import { ColumnDetailModal } from "./ColumnDetailModal";
import { INPUT_SECTION_LABEL, isRecommendedFraming, TARGET_SECTION_LABEL } from "./domainLabels";
import { DomainTopline } from "./DomainTopline";
import { PredictPreview } from "./PredictPreview";
import { SummaryRail } from "./SummaryRail";
import { TargetCard } from "./TargetCard";
import { useDomainSpec, plainName } from "./useDomainSpec";
import { useWorkflowCoupling } from "./useWorkflowCoupling";

// Heading flexes by self-reported ML expertise; the intent (choose your task) is
// constant, only the framing changes. Falls back to `intermediate` while `me` loads.
const DOMAIN_HEADING: Record<MlExpertise, string> = {
  beginner: "What are you trying to find out?",
  intermediate: "What kind of question are you asking?",
  advanced: "Select your task.",
};

export function DomainStage() {
  const goToStage = useStageTransition();
  const { track } = useTelemetry();
  useWorkflowCoupling();
  const me = useMe();
  const mlExpertise = me.data?.mlExpertise ?? "intermediate";
  const heading = DOMAIN_HEADING[mlExpertise];

  const files = useWorkflowStore((s) => s.files);
  const assumptions = useWorkflowStore((s) => s.assumptions);
  const setAssumptions = useWorkflowStore((s) => s.setAssumptions);
  const targetCol = useWorkflowStore((s) => s.targetCol);
  const setTargetColRaw = useWorkflowStore((s) => s.setTargetCol);
  const taskType = useWorkflowStore((s) => s.taskType);
  const setTaskTypeRaw = useWorkflowStore((s) => s.setTaskType);
  const setTypeOverride = useWorkflowStore((s) => s.setTypeOverride);
  const setTypeOverridesRaw = useWorkflowStore((s) => s.setTypeOverrides);
  const typeOverrides = useWorkflowStore((s) => s.typeOverrides);
  const typeOverrideOptions = useWorkflowStore((s) => s.typeOverrideOptions);
  const setTypeOverrideOptions = useWorkflowStore((s) => s.setTypeOverrideOptions);
  const setAllTypeOverrideOptions = useWorkflowStore((s) => s.setAllTypeOverrideOptions);
  const excludedCols = useWorkflowStore((s) => s.excludedCols);
  const setExcludedCol = useWorkflowStore((s) => s.setExcludedCol);
  const setExcludedColsRaw = useWorkflowStore((s) => s.setExcludedCols);
  const seedComposer = useUiStore((s) => s.seedComposer);

  // Real-only: the single real uploaded dataset drives the stage. No real datasetId
  // → upload-required state (fixture-only sessions don't reach a working Domain).
  const realFile = files.find((f) => f.datasetId && f.status === "parsed");
  const realDatasetId = realFile?.datasetId;

  // Column meanings for the detail modal. Shares Explore's query key
  // (["explore-column-narratives", datasetId]), so reaching Domain the normal way — after
  // Explore — serves this from cache rather than generating again.
  const columnNarratives = useExploreColumnNarratives(realFile?.name ?? "");

  const { proposal, persist, flush, seeding, draftedDescriptions } = useDomainSpec(
    realDatasetId,
    realFile?.id,
  );

  // Columns come from the real file (one dataset per session this slice). Keys stay
  // composite for downstream compatibility; the backend gets plain names via plainName.
  const flatCols = useMemo(
    () =>
      (realFile?.columns ?? []).map((c) => ({
        name: c.name,
        type: c.type,
        wekaType: c.wekaType,
        convertibleTo: c.convertibleTo,
        role: "normal",
        key: realFile!.id + ":" + c.name,
      })),
    [realFile],
  );
  const targetableCols = flatCols;

  // Build the full user-confirmed spec payload from current state (with optional
  // overrides for the value being changed in the same tick). Shared by the debounced
  // persist and the immediate flush so both write identical payloads.
  const buildSnapshot = (next: {
    taskType?: TaskType | null;
    targetCol?: string | null;
    assumptions?: Record<string, string[]>;
    typeOverrides?: Record<string, WekaColumnType>;
    typeOverrideOptions?: Record<string, TypeOverrideOptions>;
    excludedCols?: string[];
  }): Omit<DomainSpecificationPayload, "studySessionId"> => {
    const tt = next.taskType !== undefined ? next.taskType : taskType;
    const tc = next.targetCol !== undefined ? next.targetCol : targetCol;
    const notes = next.assumptions !== undefined ? next.assumptions : assumptions;
    const ov = next.typeOverrides !== undefined ? next.typeOverrides : typeOverrides;
    const ovOpts =
      next.typeOverrideOptions !== undefined ? next.typeOverrideOptions : typeOverrideOptions;
    // The target is never excluded — dropping the label would delete what the model
    // learns to predict. Filter it out defensively (the target chip has no exclude
    // control, so this only guards a stale key after a target switch).
    const exSet = new Set(
      (next.excludedCols !== undefined ? next.excludedCols : excludedCols).filter(
        (k) => k !== tc,
      ),
    );
    const excludedNames = flatCols.filter((c) => exSet.has(c.key)).map((c) => c.name);
    return {
      taskType: tt,
      // The backend only accepts classification/regression targets; clustering has none.
      targetColumn: tc && tt !== "clustering" ? plainName(tc) : null,
      // Carried forward from the agent's proposal into the user-confirmed spec so
      // the "why" behind a leakage flag survives past the ephemeral proposal.
      possibleLeakageColumns: proposal?.possibleLeakageColumns ?? [],
      possibleLeakageReasons: proposal?.possibleLeakageReasons ?? [],
      // Plain names the user chose to keep out of the model. The executor turns these
      // into a WEKA Remove filter (baked into the model) and the Predict form hides them.
      excludedColumns: excludedNames,
      assumptions: Object.entries(notes)
        .flatMap(([, v]) => v)
        .filter((a) => a && a.trim()),
      columns: flatCols.map((c) => {
        // Only send typeOverride when the user picked a different WEKA type than the
        // column's real one — a no-op override carries no meaning and the backend skips it.
        const picked = ov[c.key];
        const typeOverride = picked && picked !== c.wekaType ? picked : undefined;
        const role =
          c.key === tc ? "target" : exSet.has(c.key) ? "excluded" : "feature";
        return {
          name: c.name,
          role,
          description: (notes[c.key] || []).filter((a) => a && a.trim()).join(" ") || undefined,
          typeOverride,
          // Options are scoped to the type they configure: binning fields only for a
          // binned cast, mergeMin only for a plain categories cast. Emitting them
          // unconditionally would persist stale settings from a previously-chosen type
          // and, worse, send a binning strategy the backend rejects for that override.
          ...overrideOptionsFor(typeOverride, ovOpts[c.key]),
        };
      }),
    };
  };

  // Persist the snapshot (debounced) after each store update so changes save.
  const persistSnapshot = (next: {
    taskType?: TaskType | null;
    targetCol?: string | null;
    assumptions?: Record<string, string[]>;
    typeOverrides?: Record<string, WekaColumnType>;
    typeOverrideOptions?: Record<string, TypeOverrideOptions>;
    excludedCols?: string[];
  }) => persist(buildSnapshot(next));

  // Wrap the store setters: update state, emit telemetry, and persist.
  const setTargetCol = (key: string) => {
    track("target.selected", { target: plainName(key) });
    setTargetColRaw(key);
    persistSnapshot({ targetCol: key });
  };
  const setTaskType = (t: TaskType) => {
    track("task_type.selected", { taskType: t });
    setTaskTypeRaw(t);
    persistSnapshot({ taskType: t });
  };
  const onChangeColOptions = (key: string, patch: TypeOverrideOptions) => {
    track("column.role_changed", {
      column: plainName(key),
      role: typeOverrides[key] ?? "",
      ...patch,
    });
    setTypeOverrideOptions(key, patch);
    // Same-tick merge, for the same reason as onChangeColType: the store update is async.
    const nextOpts = {
      ...typeOverrideOptions,
      [key]: { ...typeOverrideOptions[key], ...patch },
    };
    persistSnapshot({ typeOverrideOptions: nextOpts });
  };
  /**
   * Commit a column detail modal's buffered draft in ONE snapshot.
   *
   * The modal buffers every edit and only saves on "Save changes", so a save can carry a
   * type, its options, an exclusion and a note together. Calling the individual handlers
   * in sequence would emit one PUT each — and each rebuilds the snapshot from the values
   * captured in THIS render, so the second would overwrite the first with stale data
   * (a type change followed by an options change persisted the options against the old
   * type). Building one snapshot from the same-tick values avoids that entirely.
   */
  const onCommitColumn = (
    key: string,
    draft: {
      type?: WekaColumnType;
      options?: TypeOverrideOptions;
      excluded?: boolean;
      description?: string;
    },
  ) => {
    const nextTypes = { ...typeOverrides };
    const nextOpts = { ...typeOverrideOptions };
    let nextExcluded = excludedCols;
    let nextAssumptions = assumptions;

    if (draft.type !== undefined) {
      track("column.role_changed", { column: plainName(key), role: draft.type });
      setTypeOverride(key, draft.type);
      nextTypes[key] = draft.type;
    }
    if (draft.options !== undefined) {
      track("column.role_changed", {
        column: plainName(key),
        role: draft.type ?? typeOverrides[key] ?? "",
        ...draft.options,
      });
      // Replace rather than merge: the modal's draft is the complete option set for the
      // chosen cast (it clears the previous cast's fields when the type changes), so a
      // merge here would resurrect stale binning/merge fields.
      nextOpts[key] = draft.options;
    }
    // Seed the binning strategy when a column becomes binned without one, so the tier
    // default (equal-size below `advanced`) is written into the spec rather than left to
    // the backend — the backend has no notion of tiers, and an absent strategy must keep
    // meaning equal-width for every spec saved before this control existed.
    const effective = draft.type ?? typeOverrides[key];
    if (effective === BINNED && nextOpts[key]?.binStrategy === undefined) {
      nextOpts[key] = {
        ...nextOpts[key],
        binStrategy: defaultBinStrategy(mlExpertise),
      };
    }
    if (draft.options !== undefined || nextOpts[key] !== typeOverrideOptions[key]) {
      setAllTypeOverrideOptions(nextOpts);
    }
    if (draft.excluded !== undefined) {
      track("column.excluded", { column: plainName(key), excluded: draft.excluded });
      setExcludedCol(key, draft.excluded);
      nextExcluded = draft.excluded
        ? [...excludedCols.filter((k) => k !== key), key]
        : excludedCols.filter((k) => k !== key);
    }
    if (draft.description !== undefined) {
      nextAssumptions = {
        ...assumptions,
        [key]: draft.description.trim() ? [draft.description] : [],
      };
      setAssumptions(nextAssumptions);
    }

    persistSnapshot({
      typeOverrides: nextTypes,
      typeOverrideOptions: nextOpts,
      excludedCols: nextExcluded,
      assumptions: nextAssumptions,
    });
  };

  // Restore the agent's recommended task type + target in one action. Bypasses the
  // wrapped setTaskType/setTargetCol (each independently debounce-persists from its
  // OWN closure, so calling them back-to-back would race and could persist a stale
  // value for whichever field changes second) — updates both raw store fields, then
  // persists a single snapshot carrying both overrides together.
  //
  // Also reverts every column's note back to its drafted description (or blank if
  // none was drafted), and every column's type override back to its real detected
  // type (i.e. clears typeOverrides entirely) — a full revert, same all-or-nothing
  // semantics as taskType/target, not a selective "only overwrite undocumented
  // columns" merge (that merge behavior is specific to the initial seed, where user
  // edits must never be clobbered).
  const resetToDefaults = () => {
    if (!proposal) return;
    track("domain.reset_to_defaults", {
      taskType: proposal.taskType,
      target: proposal.targetColumn,
    });
    const nextTaskType = proposal.taskType;
    // The proposal only ever recommends classification/regression (never
    // clustering, which has no target), so a matching target key always exists.
    const nextTargetKey = proposal.targetColumn
      ? (flatCols.find((c) => c.name === proposal.targetColumn)?.key ?? null)
      : null;
    const nextAssumptions = Object.fromEntries(
      flatCols.map((c) => [
        c.key,
        draftedDescriptions[c.name] ? [draftedDescriptions[c.name]] : [],
      ]),
    );
    // The agent does not propose exclusions, so the default state is "nothing excluded" —
    // the model learns from every non-target column until the user says otherwise.
    const nextExcluded: string[] = [];
    setTaskTypeRaw(nextTaskType);
    setTargetColRaw(nextTargetKey);
    setAssumptions(nextAssumptions);
    setTypeOverridesRaw({});
    // Clearing the types without clearing their options would strand binning settings
    // on columns that no longer have an override.
    setAllTypeOverrideOptions({});
    setExcludedColsRaw(nextExcluded);
    persistSnapshot({
      taskType: nextTaskType,
      targetCol: nextTargetKey,
      assumptions: nextAssumptions,
      typeOverrides: {},
      typeOverrideOptions: {},
      excludedCols: nextExcluded,
    });
  };

  /**
   * Set a column's whole description.
   *
   * The store keeps notes as an array for historical reasons (they were once a list of
   * discrete "assumptions"), but a column carries exactly ONE description: `buildSnapshot`
   * flattens the array with `join(" ")` and the API field is a single string. Writing one
   * element keeps that persistence byte-identical while matching what the field really is.
   * An empty value clears the array rather than storing [""], so "no description" round-trips
   * as absent instead of an empty note.
   */
  const needsTarget = taskType === "classification" || taskType === "regression";
  // The target select offers only columns WEKA can use as the class attribute for
  // the chosen task, mirroring the backend rule (domain_spec_service): regression →
  // numeric, classification → nominal (wekaType, which also excludes string/date;
  // the collapsed `type` "categorical" would wrongly include those). Clustering has
  // no target select.
  const visibleCols =
    taskType === "regression"
      ? targetableCols.filter((c) => c.type === "numeric")
      : taskType === "classification"
        ? targetableCols.filter((c) => c.wekaType === "nominal")
        : targetableCols;
  // A chosen target must also be USABLE for the task — not just present. The target
  // <select> only offers valid columns and useWorkflowCoupling clears an invalid one,
  // but a manual pick can transiently leave a target the task can't use; gate on the
  // same `visibleCols` rule so the preview's mismatch state and Continue agree.
  const targetReady =
    !needsTarget || (!!targetCol && visibleCols.some((c) => c.key === targetCol));
  // Documentation is encouraged, not required — GLAMLI drafts a note per column, so
  // columns are documented by default. The gate matches the backend: task type + target.
  const ok = !!taskType && targetReady;

  // Persist the confirmed framing to the backend BEFORE navigating to Setup — the
  // planner 422s without a saved domain spec. flush() cancels the debounce and awaits
  // the PUT, so it also covers auto-detected framing (never sent through a wrapped
  // setter) and a fast manual-pick→Continue that would otherwise lose the debounced
  // save. A save failure still lets the user through (the client is the demo authority
  // and Setup surfaces its own error).
  const [saving, setSaving] = useState(false);
  // Which column's detail modal is open (composite key), or null when closed.
  const [openColKey, setOpenColKey] = useState<string | null>(null);
  const onNext = async () => {
    setSaving(true);
    try {
      await flush(buildSnapshot({}));
    } catch (err) {
      console.warn("domain-specification flush failed", err);
    } finally {
      setSaving(false);
    }
    goToStage(3);
  };

  // Persist once when auto-detection (useWorkflowCoupling) first yields a complete
  // framing — so the spec exists on the backend even before the user clicks Continue,
  // keeping the workflow gate consistent. Guarded per-dataset so it fires once and
  // never overwrites a later user edit (those persist through the wrapped setters).
  const autoPersistedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!realDatasetId) return;
    if (autoPersistedFor.current === realDatasetId) return;
    if (!ok) return; // wait until task type (+ target, if needed) is populated
    autoPersistedFor.current = realDatasetId;
    persist(buildSnapshot({}));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [realDatasetId, ok, taskType, targetCol]);

  // --- Upload-required state (no real dataset) --------------------------------
  if (!realDatasetId) {
    return (
      <div>
        <div className="stage-eyebrow">Stage 2 of 5</div>
        <h1 className="stage-title">{heading}</h1>
        <div className="card card-pad" style={{ marginTop: 18 }}>
          <div style={{ fontWeight: 600, marginBottom: 4 }}>Upload a dataset to continue</div>
          <div className="small muted">
            Go back to Upload and add a real CSV — the Domain step works on your uploaded
            data.
          </div>
          <button
            className="btn btn-sm"
            style={{ marginTop: 12 }}
            onClick={() => goToStage(1)}
          >
            <Icon name="database" size={14} /> Back to upload
          </button>
        </div>
      </div>
    );
  }

  // Presentation-only derivations. The proposal's targetColumn/possibleLeakageColumns
  // are PLAIN names; store keys stay composite. Gates are computed live each render
  // (coupling can null the target transiently).
  //
  // Cards always render the full column list (stable across task-type switches);
  // only the topline's target <select> is numeric-only under regression, matching
  // the backend's regression-target rule. The target's card lives in its own
  // "Target column" section, pinned above "Input columns" — recomputed every
  // render, so it moves the instant targetCol changes.
  const targetCard = targetCol ? flatCols.find((c) => c.key === targetCol) : undefined;
  const inputCols = targetCard ? flatCols.filter((c) => c.key !== targetCol) : flatCols;
  // Columns the model actually learns from: inputs minus the ones the user excluded
  // (the target is already out of `inputCols`). Shared by the chip grid's "N of M"
  // label and the rail's "N selected" row so the two can never disagree.
  const activeInputCount = inputCols.filter((c) => !excludedCols.includes(c.key)).length;
  // The column whose detail modal is open (null when closed, or if the open key no
  // longer maps to a column — e.g. after a task-type switch drops it).
  const openCol = openColKey ? flatCols.find((c) => c.key === openColKey) : undefined;
  const targetName = targetCol ? plainName(targetCol) : null;
  const targetType = flatCols.find((c) => c.key === targetCol)?.type ?? null;
  // The target's WEKA-native type (not the collapsed UI type): the supervised binning
  // gate must match the backend's `target_type != "nominal"` check exactly.
  const targetWekaType = flatCols.find((c) => c.key === targetCol)?.wekaType ?? null;
  const leakageCols = proposal?.possibleLeakageColumns ?? [];
  const leakageReasons = proposal?.possibleLeakageReasons ?? [];
  const leakageReasonFor = (name: string) =>
    leakageReasons.find((r) => r.column === name);
  const recommended = isRecommendedFraming(
    proposal,
    taskType,
    targetCol,
    flatCols,
    assumptions,
    draftedDescriptions,
    typeOverrides,
    excludedCols,
  );

  // "Ask about this setup" (mirrors Setup's explain()): seed the chat composer with the
  // current framing spelled out, so the user can append a question instead of hunting for
  // the right chat prompt. Names the columns rather than counting them — the assistant
  // can't reason about a bare "16 inputs".
  const explainSetup = () => {
    // The columns the model ACTUALLY learns from: inputs minus the user's exclusions, the
    // same set activeInputCount reports in the rail, so the message can't contradict it.
    const used = inputCols
      .filter((c) => !excludedCols.includes(c.key))
      .map((c) => c.name)
      .join(", ");
    // Branch on needsTarget, not targetName: a supervised task with no target picked yet
    // still needs the "to predict" framing, not the clustering one.
    const purpose = needsTarget
      ? `to predict ${targetName ?? "the target column"}.`
      : "to find groups of similar rows.";
    seedComposer(
      `The current model will use the columns: ${used}\n\n${purpose}\n\nHere's my question: `,
    );
  };

  return (
    <div>
      <div className="stage-eyebrow">Stage 2 of 5</div>
      <h1 className="stage-title">{heading}</h1>

      <div className="dom-split">
        <div className="dom-main">
          {flatCols.length > 0 && (
            <div className="dom-page">
              {/* The preview lives INSIDE the topline card so the framing controls and
                  the "here's what that means" example read as one panel. */}
              <DomainTopline
                taskType={taskType}
                targetCol={targetCol}
                proposal={proposal}
                needsTarget={needsTarget}
                visibleTargetCols={visibleCols}
                recommended={recommended}
                mlExpertise={mlExpertise}
                onChangeTaskType={setTaskType}
                onChangeTarget={setTargetCol}
                onResetToDefaults={resetToDefaults}
              >
                <PredictPreview
                  taskType={taskType}
                  targetCol={targetCol}
                  targetName={targetName}
                  visibleCols={visibleCols}
                  inputCols={inputCols}
                  realFile={realFile}
                  datasetId={realDatasetId}
                  mlExpertise={mlExpertise}
                  onSwitchTask={setTaskType}
                />
              </DomainTopline>

              <div className="dom-cards">
                {seeding ? (
                  <p
                    className="small muted row"
                    style={{ marginTop: 0, marginBottom: 0, gap: 10, alignItems: "center" }}
                  >
                    <span aria-hidden="true" style={{ display: "inline-flex", flexShrink: 0 }}>
                      <span className="typing-dot" />
                      <span className="typing-dot" />
                      <span className="typing-dot" />
                    </span>
                    <span>Currently describing these columns for you…</span>
                  </p>
                ) : null}

                <ColumnChipGrid
                  label={INPUT_SECTION_LABEL[mlExpertise]}
                  inputCols={inputCols}
                  activeInputCount={activeInputCount}
                  totalCols={flatCols.length}
                  leakageCols={leakageCols}
                  assumptions={assumptions}
                  excludedCols={excludedCols}
                  onOpen={setOpenColKey}
                />

                {/* Clustering has no target, so the flow divider + target card only
                    appear when the task predicts a column. */}
                {needsTarget && (
                  <>
                    <div className="dom-flow-divider" aria-hidden="true">
                      <Icon name="arrow-down" size={14} />
                      <span>the model uses these to estimate</span>
                    </div>
                    <TargetCard
                      label={TARGET_SECTION_LABEL[mlExpertise]}
                      targetName={targetName}
                      targetWekaType={
                        targetCard ? (typeOverrides[targetCard.key] ?? targetCard.wekaType ?? null) : null
                      }
                      taskType={taskType}
                      mlExpertise={mlExpertise}
                      targetKey={targetCol}
                      onOpen={setOpenColKey}
                    />
                  </>
                )}
              </div>
            </div>
          )}
        </div>
        <SummaryRail
          proposal={proposal}
          taskType={taskType}
          targetName={targetName}
          onSomethingOff={explainSetup}
          onContinue={onNext}
          continueDisabled={!ok || saving}
          continueLabel={
            <>
              {saving ? "Saving…" : "Continue"} <Icon name="arrow-right" size={14} />
            </>
          }
          targetType={targetType}
          inputCount={activeInputCount}
          mlExpertise={mlExpertise}
        />
      </div>

      {openCol && (
        <ColumnDetailModal
          col={openCol}
          currentType={typeOverrides[openCol.key] ?? openCol.wekaType}
          isTarget={openCol.key === targetCol}
          isExcluded={excludedCols.includes(openCol.key)}
          leakage={leakageCols.includes(openCol.name)}
          leakageReason={leakageReasonFor(openCol.name)}
          overrideOptions={typeOverrideOptions[openCol.key]}
          onChangeColOptions={onChangeColOptions}
          mlExpertise={mlExpertise}
          // Gates the target-guided binning strategy: the supervised discretiser learns
          // its cut points from the class attribute, so it needs a categorical target.
          targetIsNominal={targetWekaType === "nominal"}
          datasetId={realDatasetId}
          narrative={columnNarratives.data?.descriptions[openCol.name]}
          assumptions={assumptions}
          // Save changes commits the whole buffered draft in one snapshot — see
          // onCommitColumn for why this isn't four sequential handler calls.
          onCommit={onCommitColumn}
          onClose={() => setOpenColKey(null)}
        />
      )}
    </div>
  );
}
