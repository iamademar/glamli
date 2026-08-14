/**
 * useStageTranscript — re-hydrates the chat panel from the persisted transcript on
 * each stage entry, so a seeded stage welcome shows on client-side navigation (not
 * only on a full boot), without duplicates or re-firing the dataset orientation.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Link } from "react-router-dom";

import type { ChatMessage } from "@/store/assistantStore";
import { useAssistantStore } from "@/store/assistantStore";
import { useSessionStore } from "@/store/sessionStore";
import { queryKeys } from "@/api/queryKeys";
import { useStageTranscript } from "@/features/assistant/useStageTranscript";

const fetchChatHistory = vi.fn();
vi.mock("@/api/chat", () => ({
  fetchChatHistory: (...args: unknown[]) => fetchChatHistory(...(args as [])),
}));

const UPLOAD_WELCOME = "Hi! I'm here to help you build a machine-learning model.";
const DOMAIN_WELCOME = "You're on Domain — let's pin down what kind of question.";

const row = (id: string, text: string, stage: number): ChatMessage => ({
  id,
  who: "assistant",
  text,
  t: "12:00",
  stage,
});

function Harness() {
  useStageTranscript();
  return (
    <div>
      <Link to="/upload">to-upload</Link>
      <Link to="/domain">to-domain</Link>
    </div>
  );
}

function renderAt(route: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const result = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[route]}>
        <Harness />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return { ...result, client };
}

beforeEach(() => {
  useAssistantStore.getState().clear();
  useSessionStore.getState().clear();
  useSessionStore.setState({ studySessionId: "session_test", datasetId: "ds1" });
  fetchChatHistory.mockReset();
});
afterEach(() => {
  useAssistantStore.getState().clear();
  useSessionStore.getState().clear();
});

describe("useStageTranscript", () => {
  it("surfaces the persisted welcome on the stage you navigate to", async () => {
    // The transcript already holds both stage welcomes (seeded backend-side).
    fetchChatHistory.mockResolvedValue([
      row("msg_u", UPLOAD_WELCOME, 1),
      row("msg_d", DOMAIN_WELCOME, 2),
    ]);

    const user = (await import("@testing-library/user-event")).default.setup();
    renderAt("/upload");

    await waitFor(() => {
      const texts = useAssistantStore.getState().messages.map((m) => m.text);
      expect(texts).toContain(UPLOAD_WELCOME);
      expect(texts).toContain(DOMAIN_WELCOME);
    });

    // Navigate to /domain → re-hydrate runs, but no duplicates appear.
    await user.click(screen.getByText("to-domain"));
    await waitFor(() => {
      const domainWelcomes = useAssistantStore
        .getState()
        .messages.filter((m) => m.text === DOMAIN_WELCOME);
      expect(domainWelcomes).toHaveLength(1);
    });
  });

  it("surfaces a welcome seeded on stage entry, after the transcript is invalidated", async () => {
    // Reproduces the real bug: the Domain welcome does NOT exist at boot — it is
    // seeded by the column-descriptions call when you arrive at /domain. The cached
    // (pre-seed) transcript therefore lacks it; only an invalidation (which
    // useDomainSpec fires after seeding) refetches the now-complete transcript.
    fetchChatHistory.mockResolvedValueOnce([row("msg_u", UPLOAD_WELCOME, 1)]); // boot
    fetchChatHistory.mockResolvedValue([
      row("msg_u", UPLOAD_WELCOME, 1),
      row("msg_d", DOMAIN_WELCOME, 2), // appears only after the seed
    ]);

    const user = (await import("@testing-library/user-event")).default.setup();
    const { client } = renderAt("/upload");
    await waitFor(() => expect(fetchChatHistory).toHaveBeenCalledTimes(1));

    // Navigate to /domain — the welcome isn't in the cached history yet.
    await user.click(screen.getByText("to-domain"));
    expect(
      useAssistantStore.getState().messages.some((m) => m.text === DOMAIN_WELCOME),
    ).toBe(false);

    // Simulate useDomainSpec seeding the welcome and invalidating the transcript.
    await client.invalidateQueries({ queryKey: queryKeys.chatHistory("session_test") });

    // The refetch now includes the welcome, and the merge surfaces it exactly once.
    await waitFor(() => {
      const domainWelcomes = useAssistantStore
        .getState()
        .messages.filter((m) => m.text === DOMAIN_WELCOME);
      expect(domainWelcomes).toHaveLength(1);
    });
  });

  it("does not refetch within the staleTime window on rapid re-entry", async () => {
    fetchChatHistory.mockResolvedValue([row("msg_u", UPLOAD_WELCOME, 1)]);
    const user = (await import("@testing-library/user-event")).default.setup();
    renderAt("/upload");

    await waitFor(() => expect(fetchChatHistory).toHaveBeenCalledTimes(1));
    // Hop away and back immediately — served from the query cache, no new request.
    await user.click(screen.getByText("to-domain"));
    await user.click(screen.getByText("to-upload"));
    expect(fetchChatHistory).toHaveBeenCalledTimes(1);
  });

  it("does nothing without an active session", () => {
    useSessionStore.getState().clear();
    renderAt("/upload");
    expect(fetchChatHistory).not.toHaveBeenCalled();
  });
});
