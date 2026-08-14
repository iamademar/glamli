/**
 * The session store — study-session identity from the backend. Kept separate
 * from the workflow working state (`workflowStore`) so telemetry context and the
 * editable five-stage state stay cleanly decoupled. Not persisted: it is
 * re-derived from `POST /api/projects/:id/open` on every boot (the backend
 * owns session resume).
 */
import { create } from "zustand";

export interface SessionIdentity {
  studySessionId: string;
  participantCode: string;
  projectId: string | null;
  condition: string;
  datasetId: string | null;
  status: string;
}

interface SessionState extends Partial<SessionIdentity> {
  ready: boolean;
  setSession: (s: SessionIdentity) => void;
  clear: () => void;
}

export const useSessionStore = create<SessionState>((set) => ({
  studySessionId: undefined,
  participantCode: undefined,
  projectId: undefined,
  condition: undefined,
  datasetId: undefined,
  status: undefined,
  ready: false,

  setSession: (s) => set({ ...s, ready: true }),
  clear: () =>
    set({
      studySessionId: undefined,
      participantCode: undefined,
      projectId: undefined,
      condition: undefined,
      datasetId: undefined,
      status: undefined,
      ready: false,
    }),
}));
