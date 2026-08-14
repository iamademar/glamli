/**
 * WorkflowRail lock logic — stages beyond maxStage are disabled; earlier stages
 * are complete; the current stage is active; clicking an unlocked stage navigates.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Routes, Route } from "react-router-dom";

import { WorkflowRail } from "@/components/WorkflowRail";
import { useWorkflowStore } from "@/store/workflowStore";
import { renderWithProviders, resetStores } from "@/test/renderWithProviders";

beforeEach(() => resetStores());
afterEach(() => resetStores());

function railHarness() {
  return (
    <Routes>
      <Route path="*" element={<WorkflowRail />} />
    </Routes>
  );
}

describe("WorkflowRail", () => {
  it("disables stages beyond maxStage", () => {
    useWorkflowStore.setState({ maxStage: 2 });
    renderWithProviders(railHarness(), { route: "/domain" });
    expect(screen.getByRole("button", { name: /Setup/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Run/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: /Predict/ })).toBeDisabled();
  });

  it("marks the current stage active and earlier ones complete", () => {
    useWorkflowStore.setState({ maxStage: 3 });
    const { container } = renderWithProviders(railHarness(), { route: "/setup" });
    const active = container.querySelector(".rail-item.active");
    expect(active?.textContent).toContain("Setup");
    // Upload + Domain are before stage 3 → complete.
    expect(container.querySelectorAll(".rail-item.complete").length).toBe(2);
  });

  it("marks the terminal Predict stage complete once reached", () => {
    useWorkflowStore.setState({ maxStage: 5 });
    const { container } = renderWithProviders(railHarness(), { route: "/predict" });
    const predict = screen.getByRole("button", { name: /Predict/ });
    // Predict is both the active stage and — being terminal — a completed one.
    expect(predict).toHaveClass("active");
    expect(predict).toHaveClass("complete");
    // Upload..Run (4) + Predict itself.
    expect(container.querySelectorAll(".rail-item.complete").length).toBe(5);
  });

  it("leaves the current non-terminal stage incomplete", () => {
    useWorkflowStore.setState({ maxStage: 4 });
    renderWithProviders(railHarness(), { route: "/run" });
    // Run is active but not yet moved past, so it keeps its numeral.
    expect(screen.getByRole("button", { name: /Run/ })).not.toHaveClass("complete");
  });

  it("navigates when an unlocked stage is clicked", async () => {
    const user = userEvent.setup();
    useWorkflowStore.setState({ maxStage: 4 });
    renderWithProviders(railHarness(), { route: "/upload" });
    await user.click(screen.getByRole("button", { name: /Run/ }));
    // The rail re-derives stage from the route; after navigating, Run is active.
    expect(document.querySelector(".rail-item.active")?.textContent).toContain("Run");
  });

  it("does nothing when a disabled stage is clicked", async () => {
    const user = userEvent.setup();
    useWorkflowStore.setState({ maxStage: 1 });
    renderWithProviders(railHarness(), { route: "/upload" });
    await user.click(screen.getByRole("button", { name: /Predict/ }));
    // Still on Upload (Predict was disabled).
    expect(document.querySelector(".rail-item.active")?.textContent).toContain("Upload");
  });
});
