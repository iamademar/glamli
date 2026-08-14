/**
 * AppShell logout — clicking "Log out" must revoke the auth session server-side
 * and reset the client to a clean slate: clear the persisted workflow (so a
 * stale uploaded file doesn't reappear) and the assistant (chat + orientation
 * seen-guard). The study session is NOT completed — reopening the project
 * resumes it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { renderWithProviders, resetStores, seedChurn } from "@/test/renderWithProviders";
import { useSessionStore } from "@/store/sessionStore";
import { useWorkflowStore } from "@/store/workflowStore";
import { useAssistantStore } from "@/store/assistantStore";

const logout = vi.fn(() => Promise.resolve());
vi.mock("@/api/auth", () => ({
  logout: () => logout(),
}));

const completeSession = vi.fn((_id: string) =>
  Promise.resolve({ id: "session_abc", status: "completed" }),
);
vi.mock("@/api/sessions", () => ({
  completeSession: (id: string) => completeSession(id),
  setStage: () => Promise.resolve(),
}));

import { AppShell } from "@/app/AppShell";

beforeEach(() => {
  resetStores();
  logout.mockClear();
  completeSession.mockClear();
  vi.spyOn(window, "confirm").mockReturnValue(true);
});
afterEach(() => {
  resetStores();
  useSessionStore.getState().clear();
  vi.restoreAllMocks();
});

describe("AppShell log out", () => {
  it("revokes the auth session and resets client state", async () => {
    // Seed an in-progress project: a parsed file, a session, and some chat.
    seedChurn();
    useSessionStore.getState().setSession({
      projectId: "project_test",
      studySessionId: "session_abc",
      participantCode: "P001",
      condition: "GLAMLI",
      datasetId: "ds1",
      status: "active",
    });
    useAssistantStore.getState().markDatasetSeen("ds1");
    await useAssistantStore.getState().injectAssistant("hello from a prior project", 1, 100);

    expect(useWorkflowStore.getState().files).toHaveLength(1);
    expect(useAssistantStore.getState().messages.length).toBeGreaterThan(0);

    renderWithProviders(<AppShell />, { route: "/projects/project_test/upload" });

    await userEvent.click(screen.getByRole("button", { name: /log out/i }));

    // Auth session revoked server-side; the study session is left active so the
    // project resumes on the next open.
    expect(logout).toHaveBeenCalled();
    expect(completeSession).not.toHaveBeenCalled();
    // Client fully reset: identity gone, the stale upload gone, the orientation
    // seen-guard gone, and the prior project's chat message gone. (The mounted
    // ChatPanel may re-seed a fresh stage intro after the reset; we only assert the
    // PRIOR message is cleared, not that the feed stays empty forever.)
    expect(useSessionStore.getState().studySessionId).toBeUndefined();
    expect(useWorkflowStore.getState().files).toEqual([]);
    expect(useAssistantStore.getState().hasSeenDataset("ds1")).toBe(false);
    const texts = useAssistantStore.getState().messages.map((m) => m.text);
    expect(texts).not.toContain("hello from a prior project");
  });

  it("does not log out when the confirm is dismissed", async () => {
    vi.spyOn(window, "confirm").mockReturnValue(false);
    renderWithProviders(<AppShell />, { route: "/projects/project_test/upload" });
    await userEvent.click(screen.getByRole("button", { name: /log out/i }));
    expect(logout).not.toHaveBeenCalled();
  });
});
