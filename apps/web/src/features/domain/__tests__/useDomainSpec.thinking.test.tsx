/**
 * useDomainSpec — chat thinking-dots while the Domain welcome is seeded + loaded.
 *
 * The welcome is seeded backend-side on /domain entry, then lands in the panel a
 * moment later via useStageTranscript's merge. These tests assert the shared
 * thinking indicator (assistantStore.pendingCount) shows across that window and
 * stops on exactly one terminal branch — when the welcome lands, when it already
 * existed, on failure, on unmount — without stranding or flashing.
 */
import { type ReactNode } from "react";

import { act, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ChatMessage } from "@/store/assistantStore";
import { useAssistantStore } from "@/store/assistantStore";
import { useSessionStore } from "@/store/sessionStore";
import { useDomainSpec } from "@/features/domain/useDomainSpec";
import { useStageTranscript } from "@/features/assistant/useStageTranscript";

const DOMAIN_WELCOME = "You're on Domain — let's pin down what kind of question.";

const requestColumnDescriptions = vi.fn();
const getColumnDescriptions = vi.fn(() => Promise.resolve(null)); // no cache — falls through to the LLM
const requestProblemSpecification = vi.fn(() => new Promise<never>(() => {})); // never resolves
const getTaskFramingProposal = vi.fn(() => Promise.resolve(null)); // no cache — falls through to the LLM
const fetchChatHistory = vi.fn();

vi.mock("@/api/columnDescriptions", () => ({
  requestColumnDescriptions: (...a: unknown[]) => requestColumnDescriptions(...(a as [])),
  getColumnDescriptions: (...a: unknown[]) => getColumnDescriptions(...(a as [])),
}));
vi.mock("@/api/domainSpecifications", () => ({
  requestProblemSpecification: (...a: unknown[]) => requestProblemSpecification(...(a as [])),
  getTaskFramingProposal: (...a: unknown[]) => getTaskFramingProposal(...(a as [])),
  putDomainSpecification: vi.fn(),
}));
vi.mock("@/api/chat", () => ({
  fetchChatHistory: (...a: unknown[]) => fetchChatHistory(...(a as [])),
}));

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/domain"]}>{children}</MemoryRouter>
    </QueryClientProvider>
  );
}

const welcomeRow = (): ChatMessage => ({
  id: "msg_d",
  who: "assistant",
  text: DOMAIN_WELCOME,
  t: "12:00",
  stage: 2,
});

beforeEach(() => {
  useAssistantStore.getState().clear();
  useSessionStore.getState().clear();
  useSessionStore.setState({ studySessionId: "session_test", datasetId: "dataset_test_001" });
  requestColumnDescriptions.mockReset();
  getColumnDescriptions.mockReset();
  getColumnDescriptions.mockResolvedValue(null);
  getTaskFramingProposal.mockReset();
  getTaskFramingProposal.mockResolvedValue(null);
  fetchChatHistory.mockReset();
});
afterEach(() => {
  useAssistantStore.getState().clear();
  useSessionStore.getState().clear();
});

describe("useDomainSpec thinking dots", () => {
  it("shows the dots during seed and stops exactly when the welcome merges", async () => {
    requestColumnDescriptions.mockResolvedValue({
      descriptions: {},
      welcomeText: DOMAIN_WELCOME,
      welcomeCreated: true,
    });
    // The hook fetches the transcript to merge the welcome in; the merge is
    // simulated manually below, but the call itself must resolve (not throw)
    // so dots stay up until the manual merge, rather than short-circuiting.
    fetchChatHistory.mockResolvedValue([]);

    renderHook(() => useDomainSpec("dataset_test_001", "f1"), { wrapper });

    // Dots up while the seed + refetch are in flight (welcome not yet in the feed).
    await waitFor(() => expect(useAssistantStore.getState().pendingCount).toBe(1));
    expect(
      useAssistantStore.getState().messages.some((m) => m.text === DOMAIN_WELCOME),
    ).toBe(false);

    // Simulate useStageTranscript landing the welcome via mergeMessages.
    act(() => useAssistantStore.getState().mergeMessages([welcomeRow()]));

    // Dots stop in the same step the welcome appears — no lingering indicator.
    expect(useAssistantStore.getState().pendingCount).toBe(0);
    expect(
      useAssistantStore.getState().messages.some((m) => m.text === DOMAIN_WELCOME),
    ).toBe(true);
  });

  it("holds dots then surfaces a welcome that exists in the DB but not the store (welcomeCreated false)", async () => {
    // The real regression: the welcome was seeded on a prior visit (welcomeCreated
    // false now) but the in-memory transcript predates it, so it's absent. The hook
    // must keep the dots and invalidate so the refetch surfaces it — not give up.
    requestColumnDescriptions.mockResolvedValue({
      descriptions: {},
      welcomeText: null,
      welcomeCreated: false,
    });
    // The hook fetches the transcript to merge the welcome in; the merge is
    // simulated manually below, but the call itself must resolve (not throw)
    // so dots stay up until the manual merge, rather than short-circuiting.
    fetchChatHistory.mockResolvedValue([]);

    renderHook(() => useDomainSpec("dataset_test_001", "f1"), { wrapper });

    // Dots stay up while the refetch is pending (welcome not yet in the feed).
    await waitFor(() => expect(useAssistantStore.getState().pendingCount).toBe(1));
    expect(
      useAssistantStore.getState().messages.some((m) => m.stage === 2),
    ).toBe(false);

    // The invalidated refetch lands the welcome via mergeMessages.
    act(() => useAssistantStore.getState().mergeMessages([welcomeRow()]));

    expect(useAssistantStore.getState().pendingCount).toBe(0);
    expect(
      useAssistantStore.getState().messages.some((m) => m.text === DOMAIN_WELCOME),
    ).toBe(true);
  });

  it("stops the dots on a seed failure", async () => {
    requestColumnDescriptions.mockRejectedValue(new Error("network"));

    renderHook(() => useDomainSpec("dataset_test_001", "f1"), { wrapper });

    await waitFor(() => expect(useAssistantStore.getState().pendingCount).toBe(0));
  });

  it("releases the dots if the hook unmounts mid-seed", async () => {
    requestColumnDescriptions.mockReturnValue(new Promise(() => {})); // never resolves

    const { unmount } = renderHook(() => useDomainSpec("dataset_test_001", "f1"), { wrapper });
    await waitFor(() => expect(useAssistantStore.getState().pendingCount).toBe(1));

    unmount();
    expect(useAssistantStore.getState().pendingCount).toBe(0);
  });

  it("does not flash dots when the welcome is already in the feed (post-refresh)", async () => {
    // Welcome hydrated at boot before the hook mounts.
    act(() => useAssistantStore.getState().mergeMessages([welcomeRow()]));
    requestColumnDescriptions.mockResolvedValue({
      descriptions: {},
      welcomeText: DOMAIN_WELCOME,
      welcomeCreated: false,
    });

    renderHook(() => useDomainSpec("dataset_test_001", "f1"), { wrapper });

    // The start gate skips acquire because a stage-2 assistant welcome is present.
    expect(useAssistantStore.getState().pendingCount).toBe(0);
    await waitFor(() => expect(requestColumnDescriptions).toHaveBeenCalled());
    expect(useAssistantStore.getState().pendingCount).toBe(0);
  });

  // The end-to-end chain the earlier (mock-only) tests missed: useDomainSpec's seed
  // resolves → invalidates → useStageTranscript refetches → mergeMessages surfaces
  // the welcome. Reproduces the live "exists in DB, absent in panel until refresh" bug.
  it("surfaces the welcome on /domain entry via the real seed→invalidate→refetch→merge chain", async () => {
    // Welcome already seeded server-side on a prior visit → welcomeCreated false.
    requestColumnDescriptions.mockResolvedValue({
      descriptions: {},
      welcomeText: null,
      welcomeCreated: false,
    });
    // Boot fetch (cached) predates the welcome; the post-invalidation refetch has it.
    fetchChatHistory.mockResolvedValueOnce([]); // initial query on mount
    fetchChatHistory.mockResolvedValue([welcomeRow()]); // after invalidation

    renderHook(
      () => {
        useStageTranscript();
        return useDomainSpec("dataset_test_001", "f1");
      },
      { wrapper },
    );

    // The welcome ends up in the panel without any manual mergeMessages, and the
    // dots have stopped — driven entirely by the real hook chain.
    await waitFor(() => {
      expect(
        useAssistantStore.getState().messages.some((m) => m.text === DOMAIN_WELCOME),
      ).toBe(true);
    });
    expect(useAssistantStore.getState().pendingCount).toBe(0);
  });
});
