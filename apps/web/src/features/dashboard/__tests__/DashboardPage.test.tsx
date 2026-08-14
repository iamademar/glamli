/** Dashboard: lists the user's projects, creates one, and opens on click. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Route, Routes } from "react-router-dom";

import { renderWithProviders } from "@/test/renderWithProviders";

const listProjects = vi.fn();
const createProject = vi.fn();
vi.mock("@/api/projects", () => ({
  listProjects: () => listProjects(),
  createProject: (input: unknown) => createProject(input),
}));
vi.mock("@/api/auth", () => ({
  fetchMe: () =>
    Promise.resolve({ id: "user_1", email: "ada@example.com", name: "Ada", createdAt: "2026" }),
  logout: () => Promise.resolve(),
}));

import { DashboardPage } from "@/features/dashboard/DashboardPage";

const PROJECTS = [
  {
    id: "project_1",
    name: "Churn model",
    createdAt: "2026-07-01T00:00:00Z",
    updatedAt: "2026-07-02T00:00:00Z",
    currentStage: "setup",
    sessionStatus: "active",
  },
  {
    id: "project_2",
    name: "Crop yields",
    createdAt: "2026-06-20T00:00:00Z",
    updatedAt: "2026-06-21T00:00:00Z",
    currentStage: null,
    sessionStatus: null,
  },
];

function renderDashboard() {
  return renderWithProviders(
    <Routes>
      <Route path="/dashboard" element={<DashboardPage />} />
      <Route path="/projects/:projectId" element={<div>opened project</div>} />
    </Routes>,
    { route: "/dashboard" },
  );
}

beforeEach(() => {
  listProjects.mockReset();
  createProject.mockReset();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("DashboardPage", () => {
  it("lists projects with their stage", async () => {
    listProjects.mockResolvedValue(PROJECTS);
    renderDashboard();

    expect(await screen.findByText("Churn model")).toBeInTheDocument();
    expect(screen.getByText("Crop yields")).toBeInTheDocument();
    expect(screen.getByText("Stage 3 · Architecture setup")).toBeInTheDocument();
    expect(screen.getByText("Not started")).toBeInTheDocument();
    expect(screen.getByText(/pick up where you left off/i)).toBeInTheDocument();
  });

  it("shows the empty state when there are no projects", async () => {
    listProjects.mockResolvedValue([]);
    renderDashboard();
    expect(await screen.findByText(/no projects yet/i)).toBeInTheDocument();
    expect(screen.queryByText(/pick up where you left off/i)).not.toBeInTheDocument();
  });

  it("creates a project and opens it", async () => {
    listProjects.mockResolvedValue([]);
    createProject.mockResolvedValue({
      id: "project_new",
      name: "Fresh start",
      createdAt: "2026-07-03T00:00:00Z",
      updatedAt: "2026-07-03T00:00:00Z",
    });
    renderDashboard();

    await userEvent.type(await screen.findByLabelText(/new project/i), "Fresh start");
    await userEvent.click(screen.getByRole("button", { name: /create project/i }));

    expect(createProject).toHaveBeenCalledWith({ name: "Fresh start" });
    expect(await screen.findByText("opened project")).toBeInTheDocument();
  });

  it("opens a project on click", async () => {
    listProjects.mockResolvedValue(PROJECTS);
    renderDashboard();

    await userEvent.click(await screen.findByText("Churn model"));
    expect(await screen.findByText("opened project")).toBeInTheDocument();
  });
});
