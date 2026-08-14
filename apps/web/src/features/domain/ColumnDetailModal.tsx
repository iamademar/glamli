/**
 * Detail modal for one column (chip-grid redesign) — opened by clicking a chip or
 * the target card. Edits the column's description notes and WEKA type, and shows the
 * leakage warning + beginner primer. Rendered inside the shared ExploreModal shell
 * (Esc/backdrop close, body-scroll lock). All edits go through the same DomainStage
 * handlers the old cards used, so persistence/telemetry are unchanged. The target is
 * chosen elsewhere (the topline select / target chip), not here.
 *
 * Split into three tabs, one per question the user is actually answering:
 *   Model       — is this column used at all (include/exclude, leakage)
 *   Type        — how is its value read (WEKA type, binning, the distribution chart)
 *   Description — what does it mean (free-text notes)
 * Model is the default: whether to use a column comes before how to read it. The AI
 * narrative sits ABOVE the strip because it's context for all three, not one tab's content.
 */
import { useState } from "react";

import { Icon } from "@/components/Icon";
import { TabStrip, type TabDef } from "@/components/TabStrip";
import type { TypeOverrideOptions, WekaColumnType } from "@/api/types";
import type { LeakageReason } from "@/api/domainSpecifications";
import type { ColumnNarrativeView } from "@/api/exploreColumnNarratives";
import { ChatPills } from "@/features/explore/ChatPills";
import { DiscussInterpretationPill } from "@/features/explore/DiscussInterpretationPill";
import { ExploreModal } from "@/features/explore/ExploreModal";
import { useColumnHistogram } from "@/features/explore/useColumnHistogram";

import { STRIP_BINS, clipRange, isDegenerate } from "./binningFacts";
import { TYPE_LABELS, typeLabel, type DomainColumn } from "./columnTypes";
import { TypeOverrideOptionsPanel } from "./TypeOverrideOptionsPanel";
import { useDatasetSummary } from "./useDatasetSummary";
import { useTypeQuestions } from "./useTypeQuestions";

type DetailTab = "model" | "type" | "description";

const TABS: TabDef<DetailTab>[] = [
  { id: "model", label: "Model", tabId: "dom-tab-model", panelId: "dom-panel-model" },
  { id: "type", label: "Type", tabId: "dom-tab-type", panelId: "dom-panel-type" },
  {
    id: "description",
    label: "Description",
    tabId: "dom-tab-description",
    panelId: "dom-panel-description",
  },
];

// Where a grounded leakage fact came from — mirrors Explore's ColumnModal label map.
const GROUNDED_LABEL: Record<NonNullable<LeakageReason["groundedSource"]>, string> = {
  dictionary: "From your notes",
  values: "From this column's values",
};

/**
 * Default follow-up offered on a flagged column — the concept question a user who has just
 * met the term needs, as opposed to the Discuss pill's "expand on this specific claim".
 * Exported (like `discussInterpretationMessage`) so the test asserts against this copy
 * rather than a duplicated string literal.
 */
export const leakageFollowUpQuestion = (columnName: string): string =>
  `What is data leak in context of ${columnName}?`;

interface ColumnDetailModalProps {
  col: DomainColumn;
  /** The column's effective WEKA type — its override if set, else its detected type. */
  currentType?: WekaColumnType;
  /** True for the target: its type is locked and it's not a leakage risk to itself. */
  isTarget: boolean;
  /** True if the user excluded this column from the model. */
  isExcluded?: boolean;
  /** True if the agent flagged this column as possible target leakage. */
  leakage?: boolean;
  /** The agent's leakage reason, split into a grounded fact + a theorized inference. */
  leakageReason?: LeakageReason;
  /** The column's current type-override refinements (bin count/strategy, merge). */
  overrideOptions?: TypeOverrideOptions;
  onChangeColOptions?: (key: string, patch: TypeOverrideOptions) => void;
  /** Gates which option controls are offered (see TypeOverrideOptionsPanel). */
  mlExpertise?: string;
  /** True when the task's target is categorical — required for supervised binning. */
  targetIsNominal?: boolean;
  /** Real dataset id, for the preview's full-dataset histogram. */
  datasetId?: string;
  /**
   * What this column means, from the shared Explore narratives agent (provenance-split:
   * a grounded fact and the model's interpretation). Absent when not yet generated, on a
   * mock fixture, or after a failed generation — in every one of those cases nothing
   * renders, matching Explore's column modal.
   */
  narrative?: ColumnNarrativeView;
  assumptions: Record<string, string[]>;
  /**
   * Persist the buffered draft on Save changes. Only the fields the user actually changed
   * are passed, so a column that was merely inspected emits no telemetry and no PUT. One
   * call rather than four so the whole draft lands in a single snapshot (see
   * `onCommitColumn` in DomainStage).
   */
  onCommit: (
    key: string,
    draft: {
      type?: WekaColumnType;
      options?: TypeOverrideOptions;
      excluded?: boolean;
      description?: string;
    },
  ) => void;
  onClose: () => void;
}

export function ColumnDetailModal({
  col,
  currentType,
  isTarget,
  isExcluded,
  leakage,
  leakageReason,
  overrideOptions,
  onChangeColOptions,
  mlExpertise,
  targetIsNominal,
  datasetId,
  narrative,
  assumptions,
  onCommit,
  onClose,
}: ColumnDetailModalProps) {
  // DomainStage mounts this per open (`{openCol && <ColumnDetailModal …>}`), so plain state
  // resets to Model for each column without an explicit effect.
  const [tab, setTab] = useState<DetailTab>("model");

  // Warm the distribution chart's data while the user is on another tab. Its hooks live in
  // TypeOverrideOptionsPanel, which is unmounted until Type is opened — so without this the
  // fetch wouldn't start until the click, and Type would always open on a skeleton. These are
  // react-query hooks keyed identically to the panel's, so this fills the cache the panel
  // reads rather than issuing a second request.
  //
  // The order matters and must mirror TypeOverrideOptionsPanel: the histogram's range comes
  // from the summary's quartiles via `clipRange`, so a different range here would mean a
  // different query key — and two fetches instead of none.
  const prefetchSummary = useDatasetSummary(datasetId);
  const prefetchClip = clipRange(prefetchSummary.data?.[col.name]);
  useColumnHistogram(
    datasetId,
    col.name,
    !!datasetId && !prefetchSummary.isLoading,
    STRIP_BINS,
    prefetchClip ? { lo: prefetchClip.lo, hi: prefetchClip.hi } : undefined,
  );

  // The store still holds an array (see `setDescription` in DomainStage); the field shows
  // it as the one string it is persisted as.
  const savedDescription = (assumptions[col.key] || [])
    .filter((a) => a && a.trim())
    .join(" ");

  // ---- Draft state -----------------------------------------------------------------
  // Nothing the user changes here is persisted until Save changes: the footer says
  // "Cancel / Save changes", so it has to mean it. DomainStage's handlers still own the
  // actual persistence (they are also `resetToDefaults`' path) — they are simply called
  // on commit rather than on every click. The modal is remounted per open
  // (`{openCol && <ColumnDetailModal …>}`), so plain useState initialisers reseed for
  // each column; Cancel just drops the draft with the unmounted component.
  const [draftType, setDraftType] = useState<WekaColumnType | undefined>(currentType);
  const [draftOptions, setDraftOptions] = useState<TypeOverrideOptions>(
    overrideOptions ?? {},
  );
  const [draftExcluded, setDraftExcluded] = useState<boolean>(!!isExcluded);
  const [draftDescription, setDraftDescription] = useState<string>(savedDescription);

  const dirty =
    draftType !== currentType ||
    draftExcluded !== !!isExcluded ||
    draftDescription !== savedDescription ||
    JSON.stringify(draftOptions) !== JSON.stringify(overrideOptions ?? {});

  const handleSave = () => {
    // Only the changed fields go in, so a column the user merely inspected emits no
    // telemetry and no PUT. They travel together in one call because DomainStage builds a
    // single snapshot from them — four sequential handlers would each rebuild the snapshot
    // from the same stale render values and clobber one another.
    onCommit(col.key, {
      ...(draftType !== currentType && draftType ? { type: draftType } : {}),
      ...(JSON.stringify(draftOptions) !== JSON.stringify(overrideOptions ?? {})
        ? { options: draftOptions }
        : {}),
      ...(draftExcluded !== !!isExcluded ? { excluded: draftExcluded } : {}),
      ...(draftDescription !== savedDescription ? { description: draftDescription } : {}),
    });
    onClose();
  };

  // The options panel patches one field at a time; merge into the draft rather than
  // replacing it, matching what setTypeOverrideOptions does in the store.
  const patchDraftOptions = (_key: string, patch: TypeOverrideOptions) => {
    setDraftOptions((prev) => ({ ...prev, ...patch }));
  };

  const detected = col.wekaType;
  const options: string[] = detected ? [detected, ...(col.convertibleTo ?? [])] : [];
  const canEditType = !isTarget && !!detected && (col.convertibleTo?.length ?? 0) > 0;
  // Never show the leakage warning on the target's own card (see DomainStage).
  const showLeakage = leakage && !isTarget;
  const leakGrounded = leakageReason?.grounded?.trim();
  const leakTheorized = leakageReason?.theorized?.trim();
  // The leak interpretation shown (and quoted by the Discuss pill): the agent's "why" if it
  // had one, else a canned fallback so the block is never empty.
  const leakText = leakTheorized || "Check this column before using it as a model input.";
  const narrativeGrounded = narrative?.grounded?.trim();
  const narrativeTheorized = narrative?.theorized?.trim();

  // Follow-up questions for the Type tab, generated for the cast the user currently has
  // selected. Unlike the Model tab's leak row this is NOT conditional on leakage — every
  // column gets it. Two exceptions, both matching what the panel below actually renders:
  // a degenerate column (the panel replaces its controls with a single note, so there is
  // nothing to ask about) and a mock file with no datasetId (the hook stays disabled).
  // Keyed off the DRAFT type: the questions describe what is on screen, and the preview
  // below already reflects the unsaved choice.
  const effectiveType = draftType ?? detected;
  const degenerate = isDegenerate(prefetchSummary.data?.[col.name]);
  const typeQuestions = useTypeQuestions({
    datasetId,
    columnName: col.name,
    wekaType: effectiveType,
    // Only fetch once the user is actually on Type — a Model-tab-only visit spends nothing.
    enabled: tab === "type" && !degenerate,
  });

  const title = (
    <span className="dom-detail-head">
      <span className="dom-detail-chip">{col.name}</span>
      <span className="dom-detail-type">{typeLabel(col, draftType)}</span>
    </span>
  );

  const footer = (
    <div className="modal-footer">
      <button className="btn btn-ghost" onClick={onClose}>
        Cancel
      </button>
      <button className="btn btn-primary" onClick={handleSave} disabled={!dirty}>
        Save changes
      </button>
    </div>
  );

  return (
    <ExploreModal
      onClose={onClose}
      ariaLabel={"Column " + col.name}
      xwide
      title={title}
      footer={footer}
    >
      <TabStrip tabs={TABS} active={tab} onChange={setTab} ariaLabel="Column settings" />

      {tab === "model" && (
        <TabPanel id="dom-panel-model" labelledBy="dom-tab-model">
          {/* Decision first, then the evidence for it: what the column is (narrative), then
              what's risky about it (leakage). */}
          {/* Exclusion is only meaningful for input columns — the target is what the model
              predicts, so it can't be excluded. */}
          {!isTarget && (
            <>
              <div className="dom-detail-fieldlabel">In the model</div>
              <div className="dom-detail-typerow">
                <label className="dom-detail-exclude">
                  <input
                    type="checkbox"
                    checked={!draftExcluded}
                    aria-label="Include this column in the model"
                    onChange={(e) => setDraftExcluded(!e.target.checked)}
                  />
                  <span>
                    {draftExcluded
                      ? "Excluded — the model won't learn from this column."
                      : "Included — the model learns from this column."}
                  </span>
                </label>
              </div>
            </>
          )}

          {/* The target has no include/exclude control and can't leak to itself, so without
              this its Model tab would open on the narrative with no framing. */}
          {isTarget && (
            <>
              <div className="dom-detail-fieldlabel">In the model</div>
              <p className="small muted dom-detail-targetnote">
                This is the column the model predicts, so it&apos;s always part
                of the task and can&apos;t be excluded.
              </p>
            </>
          )}

          {/* What this column MEANS, from the shared Explore narratives agent — the evidence
              behind the include/exclude call above. Lives here rather than above the tabs
              because that decision is the one it informs. The Type tab's chart covers the
              column's shape (computed exactly); this covers its meaning. Renders nothing at
              all when there's no narrative — never a placeholder. Suppressed while a leak is
              flagged: the leak warning below carries its own grounded/theorized blocks, and
              the near-identical narrative would bury the warning rather than inform it. */}
          {!showLeakage && (narrativeGrounded || narrativeTheorized) && (
            <div className="dom-detail-narrative">
              {narrativeGrounded && narrative?.groundedSource && (
                <div className="xp-modal-grounded">
                  <div className="xp-modal-source-label mono">
                    {GROUNDED_LABEL[narrative.groundedSource]}
                  </div>
                  <p className="xp-modal-description">{narrativeGrounded}</p>
                </div>
              )}
              {narrativeTheorized && (
                <div className="xp-modal-theorized">
                  <div className="xp-modal-source-label mono">AI Interpretation</div>
                  <p className="xp-modal-description">{narrativeTheorized}</p>
                  <DiscussInterpretationPill
                    interpretation={narrativeTheorized}
                    onClose={onClose}
                  />
                </div>
              )}
            </div>
          )}

          {/* The leak case uses the SAME block as the narrative above — same container, same
              grounded/theorized layout — so the two states of this slot read as one design
              rather than two. Only the "Possible data leak" flag is leakage-specific;
              `is-warn` tints just that, not the shared blocks. */}
          {showLeakage && (
            <>
              <div className="dom-detail-narrative dom-detail-warn">
                {/* Split by provenance, mirroring Explore's column modal: a grounded fact
                    (only when the agent had one) then the model's theorized "why". */}
                {leakGrounded && leakageReason?.groundedSource && (
                  <div className="xp-modal-grounded">
                    <div className="xp-modal-source-label mono">
                      {GROUNDED_LABEL[leakageReason.groundedSource]}
                    </div>
                    <p className="xp-modal-description">{leakGrounded}</p>
                  </div>
                )}
                <div className="xp-modal-theorized">
                  {/* The leak flag sits inside the interpretation block rather than heading
                      the whole thing: the leak IS the AI's read of this column, so it belongs
                      to the theorized side. It goes on its own line under the source label,
                      keeping its own warning font/colour (.dom-detail-warn-head) despite the
                      mono/uppercase label above it. */}
                  <div className="xp-modal-source-label mono">AI Interpretation</div>
                  <div className="dom-detail-warn-head">
                    <Icon name="info" size={14} />
                    <strong>Possible data leak</strong>
                  </div>
                  <p className="xp-modal-description">{leakText}</p>
                  <DiscussInterpretationPill interpretation={leakText} onClose={onClose} />
                </div>
              </div>
              {/* Sits OUTSIDE the warn block: .xp-pills-wrap draws its own top rule, which
                  should read as separating the follow-up row from the whole leak block rather
                  than as a divider inside the warning. Unlike the Discuss pill above (which
                  quotes this column's specific interpretation back), this asks the concept
                  question — what data leakage even is — for a user meeting the term here. */}
              <ChatPills questions={[leakageFollowUpQuestion(col.name)]} onClose={onClose} />
            </>
          )}
        </TabPanel>
      )}

      {tab === "type" && (
        <TabPanel id="dom-panel-type" labelledBy="dom-tab-type">
          <div className="dom-detail-fieldlabel">Type</div>
          <div className="dom-detail-typerow">
            {canEditType ? (
              <span className="xp-cfg-select-wrap">
                <select
                  className="xp-cfg-select"
                  value={draftType ?? detected}
                  aria-label="Change this column's type"
                  onChange={(e) => {
                    const next = e.target.value as WekaColumnType;
                    setDraftType(next);
                    // Switching the cast strands the previous one's refinements (binning
                    // fields on a categories cast, mergeMin on a binned one). Clear them so
                    // the draft never carries a combination the backend rejects — the same
                    // rule `overrideOptionsFor` applies when the spec is built.
                    setDraftOptions({});
                  }}
                >
                  {options.map((t) => (
                    <option key={t} value={t}>
                      {TYPE_LABELS[t] ?? t}
                    </option>
                  ))}
                </select>
              </span>
            ) : (
              <span className="small muted">
                {isTarget
                  ? "The target column's type can't be changed."
                  : "This column's type can't be converted."}
              </span>
            )}
          </div>

          {/* Refinements to the chosen cast — only rendered for a type that has any, and only
              while the type is still editable (the target's type is locked). */}
          {/* The data strip is persistent — it renders for every column whose distribution we
              can show, not only convertible ones, so the user always sees what they're
              deciding about. The panel itself decides which controls (if any) apply. */}
          {onChangeColOptions && (
            <TypeOverrideOptionsPanel
              effectiveType={draftType ?? detected ?? ""}
              detectedType={detected}
              columnKey={col.key}
              columnName={col.name}
              options={draftOptions}
              onChange={patchDraftOptions}
              mlExpertise={mlExpertise}
              targetIsNominal={!!targetIsNominal}
              datasetId={datasetId}
            />
          )}

          {/* Questions about the cast currently selected above — regenerated when the type
              changes, cached per (column, type) so tuning the strategy or dragging the bin
              slider doesn't churn the pills. Renders nothing while there's no result, so a
              mock file or a failed generation simply shows no row. */}
          {!degenerate && (
            <ChatPills
              questions={typeQuestions.data}
              loading={typeQuestions.isLoading}
              onClose={onClose}
            />
          )}
        </TabPanel>
      )}

      {tab === "description" && (
        <TabPanel id="dom-panel-description" labelledBy="dom-tab-description">
          {/* One column, one description. It was previously a list with Add/delete, but the
              persisted field is a single string (`buildSnapshot` join(" ")s the array), so
              the list implied a structure that never survived a round-trip. */}
          <div className="dom-detail-fieldlabel">Description</div>
          <textarea
            className="dom-detail-description"
            value={draftDescription}
            rows={2}
            aria-label={`Description for ${col.name}`}
            placeholder="What this column means, in your own words."
            onChange={(e) => {
              setDraftDescription(e.target.value);
              e.target.style.height = "auto";
              e.target.style.height = e.target.scrollHeight + "px";
            }}
            ref={(el) => {
              if (el) {
                el.style.height = "auto";
                el.style.height = el.scrollHeight + "px";
              }
            }}
          />
        </TabPanel>
      )}
    </ExploreModal>
  );
}

/** One tab's content, wired to its tab button for screen readers. */
function TabPanel({
  id,
  labelledBy,
  children,
}: {
  id: string;
  labelledBy: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className="xp-tabpanel"
      role="tabpanel"
      id={id}
      aria-labelledby={labelledBy}
    >
      {children}
    </div>
  );
}
