/**
 * ProjectGate — boots the route's project before the app renders.
 *
 * Reads `:projectId`, calls `POST /api/projects/:id/open` (start-or-resume),
 * stores the session identity, and syncs the workflow rail's `maxStage` UP from
 * the server's `current_stage` (so a reopened project restores how far the user
 * got — never lowers client progress). If the persisted workflow state belongs
 * to a different project, it is reset first so files/progress never leak across
 * projects. While loading it shows a minimal spinner; on error, a retry card.
 * Children render only once the session is ready.
 */
import { type ReactNode, useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams } from "react-router-dom";

import { fetchChatHistory } from "@/api/chat";
import { openProject } from "@/api/projects";
import { queryKeys } from "@/api/queryKeys";
import { stageNumberOf } from "@/app/stages";
import { rehydrateWorkflow } from "@/features/workflow/rehydrateWorkflow";
import { installTelemetryUnloadFlush } from "@/lib/telemetryClient";
import { useAssistantStore } from "@/store/assistantStore";
import { useEdaChecklistStore } from "@/store/edaChecklistStore";
import { useSessionStore } from "@/store/sessionStore";
import { useWorkflowStore } from "@/store/workflowStore";

const centeredStyle: React.CSSProperties = {
  height: "100vh",
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: 14,
};

export function ProjectGate({ children }: { children: ReactNode }) {
  const { projectId } = useParams();
  const setSession = useSessionStore((s) => s.setSession);
  const reachStage = useWorkflowStore((s) => s.reachStage);
  // Holds the boot spinner while working state is rebuilt from the server, so a
  // stage never renders over the empty store and flashes a wrong empty state
  // (/run would show "Nothing to run yet." for a model that finished days ago).
  const [rehydrating, setRehydrating] = useState(false);

  useEffect(() => {
    installTelemetryUnloadFlush();
  }, []);

  const query = useQuery({
    queryKey: queryKeys.session(projectId ?? ""),
    queryFn: () => openProject(projectId as string),
    enabled: projectId != null,
    retry: 1,
    staleTime: Infinity,
  });

  // On success, populate the session store + sync rail progress from the server.
  useEffect(() => {
    if (!query.data) return;
    const s = query.data;

    // The workflow blob persists in sessionStorage across navigations; if it
    // belongs to another project (or a legacy tokened session), reset it so
    // project B never shows project A's uploads/progress.
    const workflow = useWorkflowStore.getState();
    if (workflow.projectId !== s.projectId) {
      workflow.reset();
      useAssistantStore.getState().clear();
      useEdaChecklistStore.getState().reset();
      useWorkflowStore.getState().setProjectId(s.projectId);
    }

    setSession({
      studySessionId: s.id,
      participantCode: s.participantCode,
      projectId: s.projectId,
      condition: s.condition,
      datasetId: s.datasetId,
      status: s.status,
    });
    // Restore how far the user got (reachStage only ever raises maxStage).
    reachStage(stageNumberOf(s.currentStage));

    // The reset above (and a fresh tab, since the store is sessionStorage-backed)
    // leaves the rail saying "Stage 4 reached" over empty stage state. Rebuild the
    // artefact ids from the server so the stages agree with the rail. Guarded on an
    // empty store, so same-tab navigation — where the state survived — never refetches.
    if (useWorkflowStore.getState().files.length === 0) {
      setRehydrating(true);
      void rehydrateWorkflow(s.id)
        .catch(() => {
          /* a stage's own empty state is an acceptable fallback; never block boot */
        })
        .finally(() => setRehydrating(false));
    }

    // Re-hydrate the chat panel from the persisted transcript so it survives a
    // refresh. Non-blocking: a failure leaves an empty panel rather than stalling
    // boot. `markSeenDatasetId` stops the proactive greeter from injecting a
    // duplicate orientation for a dataset that was already greeted in this history.
    void fetchChatHistory(s.id)
      .then((msgs) => {
        if (msgs.length === 0) return;
        // Merge (not replace) so this composes with the per-stage re-hydrate in
        // useStageTranscript; into an empty boot feed it behaves like setMessages.
        useAssistantStore
          .getState()
          .mergeMessages(msgs, { markSeenDatasetId: s.datasetId ?? null });
      })
      .catch(() => {
        /* empty panel is an acceptable fallback; never block the app */
      });
  }, [query.data, setSession, reachStage]);

  if (query.isLoading || rehydrating) {
    return (
      <div style={centeredStyle}>
        <div className="loader" />
        <div className="muted">Opening your project…</div>
      </div>
    );
  }

  if (query.isError || !query.data) {
    return (
      <div style={centeredStyle}>
        <div className="card card-pad" style={{ maxWidth: 420 }}>
          <div style={{ fontWeight: 600, marginBottom: 8 }}>Couldn’t open this project</div>
          <div className="small">
            <div className="small muted" style={{ marginBottom: 12 }}>
              {query.error instanceof Error ? query.error.message : "The service is unreachable."}
            </div>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn btn-sm" onClick={() => void query.refetch()}>
                Try again
              </button>
              <Link className="btn btn-sm btn-ghost" to="/dashboard">
                Back to dashboard
              </Link>
            </div>
          </div>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
