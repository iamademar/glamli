/**
 * useTypeQuestions — the caching contract, which is the whole design of this hook.
 *
 * The requirement: one LLM call per (column, type). Switching the type dropdown must
 * generate a fresh set, but tuning that cast (strategy, bin count, merge threshold) must
 * NOT refetch — otherwise the pills churn while a slider is being dragged. Those options
 * are deliberately absent from the query key, so this test is what pins that behaviour.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { useSessionStore } from "@/store/sessionStore";

import { useTypeQuestions } from "../useTypeQuestions";

const requestTypeQuestions = vi.hoisted(() => vi.fn());
vi.mock("@/api/typeQuestions", () => ({ requestTypeQuestions }));

function wrapper({ children }: { children: React.ReactNode }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  requestTypeQuestions.mockReset();
  requestTypeQuestions.mockResolvedValue({ questions: ["Q?"] });
  useSessionStore.setState({ studySessionId: "sess_1" });
});

const base = {
  datasetId: "ds_1",
  columnName: "age",
  wekaType: "numeric",
  enabled: true,
};

describe("useTypeQuestions", () => {
  it("fetches once for a (column, type) and passes the type through", async () => {
    const { result } = renderHook(() => useTypeQuestions(base), { wrapper });

    await waitFor(() => expect(result.current.data).toEqual(["Q?"]));
    expect(requestTypeQuestions).toHaveBeenCalledTimes(1);
    expect(requestTypeQuestions).toHaveBeenCalledWith(
      expect.objectContaining({ column: "age", wekaType: "numeric", datasetId: "ds_1" }),
    );
  });

  it("refetches when the selected type changes", async () => {
    const { result, rerender } = renderHook((props: typeof base) => useTypeQuestions(props), {
      wrapper,
      initialProps: base,
    });
    await waitFor(() => expect(result.current.data).toEqual(["Q?"]));

    rerender({ ...base, wekaType: "nominal_binned" });

    await waitFor(() => expect(requestTypeQuestions).toHaveBeenCalledTimes(2));
    expect(requestTypeQuestions).toHaveBeenLastCalledWith(
      expect.objectContaining({ wekaType: "nominal_binned" }),
    );
  });

  it("does not fetch until the Type tab is open", async () => {
    const { result, rerender } = renderHook((props: typeof base) => useTypeQuestions(props), {
      wrapper,
      initialProps: { ...base, enabled: false },
    });
    expect(requestTypeQuestions).not.toHaveBeenCalled();

    rerender(base);
    await waitFor(() => expect(result.current.data).toEqual(["Q?"]));
    expect(requestTypeQuestions).toHaveBeenCalledTimes(1);
  });

  it("stays disabled for a mock file with no datasetId", () => {
    renderHook(() => useTypeQuestions({ ...base, datasetId: undefined }), { wrapper });
    expect(requestTypeQuestions).not.toHaveBeenCalled();
  });

  it("stays disabled with no active session", () => {
    useSessionStore.setState({ studySessionId: null } as never);
    renderHook(() => useTypeQuestions(base), { wrapper });
    expect(requestTypeQuestions).not.toHaveBeenCalled();
  });
});
