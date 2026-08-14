/**
 * Test helper: render a component inside a MemoryRouter + QueryClientProvider,
 * with the option to seed the workflow store first (e.g. a parsed fixture so the
 * stages have data to render).
 */
import { type ReactElement } from "react";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, type RenderOptions } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import { makeFile, mergedSchema, migrateInitialAssumptions } from "@/mocks/schema";
import { useWorkflowStore } from "@/store/workflowStore";
import { useAssistantStore } from "@/store/assistantStore";
import { useSessionStore } from "@/store/sessionStore";
import { useUiStore } from "@/store/uiStore";

export function resetStores() {
  useWorkflowStore.getState().reset();
  useAssistantStore.getState().clear();
  useSessionStore.getState().clear();
  useUiStore.setState({ composerDraft: "", pendingAnswers: {}, composerSeed: null });
}

/** Seed the workflow store with a single parsed customer_churn fixture. */
export function seedChurn() {
  const file = makeFile("customer_churn", { id: "f1" });
  const schema = mergedSchema([file], []);
  const targetKey =
    schema.groups[0].columns.find((c) => c.name === "churned") != null
      ? "f1:churned"
      : null;
  useWorkflowStore.setState({
    files: [file],
    merges: [],
    assumptions: migrateInitialAssumptions(file),
    targetCol: targetKey,
    taskType: "classification",
    maxStage: 5,
    runDone: true,
  });
}

/** Like {@link seedChurn} but the file carries a real `datasetId` — used by the
 *  real-only Domain stage (plan 07), which requires an uploaded dataset. */
export function seedChurnReal(datasetId = "dataset_test_001") {
  seedChurn();
  const files = useWorkflowStore.getState().files.map((f) => ({ ...f, datasetId }));
  useWorkflowStore.setState({ files, projectId: "project_test" });
  useSessionStore.setState({
    studySessionId: "session_test",
    projectId: "project_test",
    ready: true,
  });
}

export function renderWithProviders(
  ui: ReactElement,
  { route = "/", ...options }: { route?: string } & Omit<RenderOptions, "wrapper"> = {},
) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(ui, {
    wrapper: ({ children }) => (
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[route]}>{children}</MemoryRouter>
      </QueryClientProvider>
    ),
    ...options,
  });
}
