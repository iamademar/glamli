/**
 * Typed wrappers over the HTTP client for the study-session endpoints.
 * Response interfaces mirror the backend's camelCase wire shapes (Pydantic
 * serialization_alias). Sessions are created/resumed via the project endpoints
 * (`openProject` in projects.ts); these wrappers cover the per-session calls.
 */
import { client } from "./client";

/** SessionStateResponse on the wire. */
export interface SessionState {
  id: string;
  participantCode: string;
  projectId: string | null;
  condition: string;
  datasetId: string | null;
  currentStage: string;
  status: string;
  startedAt: string;
  completedAt: string | null;
  resumed: boolean;
}

/** WorkflowStateResponse on the wire. */
export interface WorkflowState {
  currentStage: string;
  allowedTransitions: string[];
  blocked: Record<string, string>;
  /** Rehydration ids — the artefacts this session resolved to, for a client
   *  rebuilding working state it lost (see features/workflow/rehydrateWorkflow).
   *  Null until the session has got that far. */
  datasetId: string | null;
  /** The latest CONFIRMED plan; an unconfirmed proposal is not runnable. */
  experimentPlanId: string | null;
  modelRunId: string | null;
}

export function getSession(id: string): Promise<SessionState> {
  return client.get<SessionState>(`/study-sessions/${id}`);
}

export function getWorkflow(id: string): Promise<WorkflowState> {
  return client.get<WorkflowState>(`/study-sessions/${id}/workflow`);
}

/** Advance/return a session's current stage. PATCH; 409 if the move is illegal. */
export function setStage(id: string, stage: string): Promise<SessionState> {
  return client.patch<SessionState>(`/study-sessions/${id}/stage`, { stage });
}

/** Mark a session finished (status → "completed"). Opening the project again
 * starts a fresh session. */
export function completeSession(id: string): Promise<{ id: string; status: string }> {
  return client.post<{ id: string; status: string }>(`/study-sessions/${id}/complete`);
}
