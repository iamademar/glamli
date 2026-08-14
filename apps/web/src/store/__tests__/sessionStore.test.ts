/**
 * sessionStore — set/clear and the `ready` flag.
 */
import { afterEach, describe, expect, it } from "vitest";

import { useSessionStore } from "@/store/sessionStore";

afterEach(() => useSessionStore.getState().clear());

describe("sessionStore", () => {
  it("starts not-ready and empty", () => {
    expect(useSessionStore.getState().ready).toBe(false);
    expect(useSessionStore.getState().studySessionId).toBeUndefined();
  });

  it("setSession marks ready and stores identity", () => {
    useSessionStore.getState().setSession({
      projectId: "project_test",
      studySessionId: "session_1",
      participantCode: "P001",
      condition: "GLAMLI",
      datasetId: "ds1",
      status: "active",
    });
    const s = useSessionStore.getState();
    expect(s.ready).toBe(true);
    expect(s.studySessionId).toBe("session_1");
    expect(s.datasetId).toBe("ds1");
  });

  it("clear resets identity and ready", () => {
    useSessionStore.getState().setSession({
      projectId: "project_test",
      studySessionId: "session_1",
      participantCode: "P001",
      condition: "GLAMLI",
      datasetId: null,
      status: "active",
    });
    useSessionStore.getState().clear();
    expect(useSessionStore.getState().ready).toBe(false);
    expect(useSessionStore.getState().participantCode).toBeUndefined();
  });
});
