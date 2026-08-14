/**
 * The app router. Public pages: `/` (homepage) and `/welcome` (the anonymous
 * session start — there are no accounts, so this is the only way in).
 * Everything else requires a signed-in participant (RequireAuth). The workflow
 * lives under the active project (`/projects/:projectId/...`) behind
 * ProjectGate, which starts/resumes that project's session; `/dashboard` lists
 * the participant's projects. Explore is a child of upload (a subview), not a
 * rail step.
 */
import { createBrowserRouter, Navigate, useParams } from "react-router-dom";

import { AppShell } from "./AppShell";
import { ProjectGate } from "./ProjectGate";
import { PublicOnly, RequireAuth } from "./RequireAuth";
import { pathForStage } from "./stages";
import { useWorkflowStore } from "@/store/workflowStore";
import { HomePage } from "@/features/home/HomePage";
import { WelcomeAnonymous } from "@/features/auth/WelcomeAnonymous";
import { DashboardPage } from "@/features/dashboard/DashboardPage";
import { UploadStage } from "@/features/upload/UploadStage";
import { DomainStage } from "@/features/domain/DomainStage";
import { SetupStage } from "@/features/setup/SetupStage";
import { RunStage } from "@/features/run/RunStage";
import { PredictStage } from "@/features/predict/PredictStage";
import { ExploreView } from "@/features/explore/ExploreView";

/** Land on the furthest stage reached (synced from the server by ProjectGate). */
function ProjectIndexRedirect() {
  const { projectId } = useParams();
  const maxStage = useWorkflowStore((s) => s.maxStage);
  return <Navigate to={pathForStage(projectId as string, maxStage)} replace />;
}

export const router = createBrowserRouter([
  { path: "/", element: <HomePage /> },
  {
    // Guarded: re-submitting this while signed in would mint a second
    // participant and orphan the first one's work.
    path: "/welcome",
    element: (
      <PublicOnly>
        <WelcomeAnonymous />
      </PublicOnly>
    ),
  },
  {
    path: "/dashboard",
    element: (
      <RequireAuth>
        <DashboardPage />
      </RequireAuth>
    ),
  },
  {
    path: "/projects/:projectId",
    element: (
      <RequireAuth>
        <ProjectGate>
          <AppShell />
        </ProjectGate>
      </RequireAuth>
    ),
    children: [
      { index: true, element: <ProjectIndexRedirect /> },
      { path: "upload", element: <UploadStage /> },
      { path: "upload/explore", element: <ExploreView /> },
      { path: "domain", element: <DomainStage /> },
      { path: "setup", element: <SetupStage /> },
      { path: "run", element: <RunStage /> },
      { path: "predict", element: <PredictStage /> },
      { path: "*", element: <ProjectIndexRedirect /> },
    ],
  },
  { path: "*", element: <Navigate to="/" replace /> },
]);
