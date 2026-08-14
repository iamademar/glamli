/**
 * Project API wrappers. A project is the user-owned container for one ML
 * workflow; opening it starts/resumes its study session (SessionState).
 */
import { client } from "./client";
import type { SessionState } from "./sessions";

/** ProjectResponse on the wire. */
export interface Project {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

/** ProjectListItem on the wire: project + its active session's stage (if any). */
export interface ProjectListItem extends Project {
  currentStage: string | null;
  sessionStatus: string | null;
}

export function createProject(input: { name: string }): Promise<Project> {
  return client.post<Project>("/projects", input);
}

export async function listProjects(): Promise<ProjectListItem[]> {
  const res = await client.get<{ projects: ProjectListItem[] }>("/projects");
  return res.projects;
}

/** Start or resume the project's session (the ProjectGate boot call). */
export function openProject(projectId: string): Promise<SessionState> {
  return client.post<SessionState>(`/projects/${encodeURIComponent(projectId)}/open`);
}
