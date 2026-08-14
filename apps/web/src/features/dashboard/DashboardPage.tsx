/** Dashboard (protected): the signed-in user's projects. Create a project to
 * start a new workflow; open one to resume where its session left off.
 *
 * Second page migrated to the Glamli design system. Everything renders inside
 * <DsScope>, which scopes the DS tokens to this subtree. Notes before editing:
 *   - No global classes here (.topbar, .card, .btn, .pill…). --border-strong
 *     and --danger exist in both systems with different values, so a global
 *     class would silently resolve to DS colours. The absence of className is
 *     the proof this page is contained.
 *   - The topbar is rebuilt inline rather than reusing .topbar/.brand-mark,
 *     which AppShell and HomePage still render. Those keep the sage "G" tile;
 *     this page follows the kit's rule that no mark was supplied, so the
 *     wordmark is set in type.
 *   - The DS ships one light palette, so this page stays light even with the
 *     app's dark toggle on. Intended, not a bug.
 */
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";

import { updateMlExpertise, type MlExpertise } from "@/api/auth";
import { createProject, listProjects, type ProjectListItem } from "@/api/projects";
import { queryKeys } from "@/api/queryKeys";
import { useMe } from "@/app/RequireAuth";
import { STAGES, stageNumberOf } from "@/app/stages";
import { useLogout } from "@/features/auth/useLogout";
import { Alert, Button, Card, DsScope, TextField } from "@/ds";

const ML_EXPERTISE_LABELS: Record<MlExpertise, string> = {
  beginner: "New to ML",
  intermediate: "Know the basics",
  advanced: "Comfortable with ML",
};

function stageLabel(project: ProjectListItem): string {
  const key = project.currentStage;
  if (!key) return "Not started";
  const stage = STAGES.find((s) => s.num === stageNumberOf(key));
  return stage ? `Stage ${stage.num} · ${stage.title}` : key;
}

function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

export function DashboardPage() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const me = useMe();
  const onLogout = useLogout();
  const [name, setName] = useState("");

  const projects = useQuery({ queryKey: queryKeys.projects(), queryFn: listProjects });

  const create = useMutation({
    mutationFn: () => createProject({ name: name.trim() }),
    onSuccess: (project) => {
      setName("");
      void queryClient.invalidateQueries({ queryKey: queryKeys.projects() });
      navigate(`/projects/${project.id}`);
    },
  });

  const updateExpertise = useMutation({
    mutationFn: (value: MlExpertise) => updateMlExpertise(value),
    onSuccess: (user) => {
      queryClient.setQueryData(queryKeys.me(), user);
    },
  });

  // Undefined while loading, so the resume hint stays hidden until the list is
  // known — it must not render and then disappear once the query resolves.
  const hasProjects = (projects.data?.length ?? 0) > 0;

  return (
    <DsScope
      style={{
        display: "flex",
        flexDirection: "column",
        alignItems: "stretch",
        justifyContent: "flex-start",
        padding: 0,
      }}
    >
      <header
        style={{
          display: "flex",
          alignItems: "center",
          gap: "var(--space-4)",
          padding: "12px 24px",
          borderBottom: "1px solid var(--line)",
          background: "var(--paper)",
          flexShrink: 0,
        }}
      >
        <span
          style={{
            fontWeight: "var(--weight-bold)",
            fontSize: "var(--text-section)",
            letterSpacing: "var(--tracking-heading)",
          }}
        >
          GLAMLI
        </span>
        <div
          style={{
            marginLeft: "auto",
            display: "flex",
            alignItems: "center",
            gap: "var(--space-3)",
            fontSize: "var(--text-hint-size)",
            color: "var(--ink-muted)",
          }}
        >
          {me.data && <span>{me.data.name}</span>}
          {me.data && (
            <select
              aria-label="ML expertise level"
              style={{
                font: "inherit",
                color: "var(--ink-muted)",
                background: "transparent",
                border: "1px solid var(--line-strong)",
                borderRadius: "var(--radius-sm)",
                padding: "4px 8px",
              }}
              value={me.data.mlExpertise}
              disabled={updateExpertise.isPending}
              onChange={(e) => updateExpertise.mutate(e.target.value as MlExpertise)}
            >
              {Object.entries(ML_EXPERTISE_LABELS).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
          )}
          <Button type="button" variant="quiet" size="sm" onClick={onLogout}>
            Log out
          </Button>
        </div>
      </header>

      <main
        style={{
          flex: 1,
          minHeight: 0,
          overflowY: "auto",
          padding: "var(--space-6) var(--space-5) var(--space-8)",
        }}
      >
        <div style={{ maxWidth: 760, margin: "0 auto" }}>
          <h1 style={{ fontSize: "var(--text-stage-title)", marginBottom: "var(--space-1)" }}>
            Your projects
          </h1>
          <p
            style={{
              marginBottom: "var(--space-5)",
              fontSize: "var(--text-support-size)",
              color: "var(--ink-muted)",
              maxWidth: "none",
            }}
          >
            Each project is one dataset-to-model workflow.
            {hasProjects && " Open one to pick up where you left off."}
          </p>

          <Card style={{ marginBottom: "var(--space-5)" }}>
            <form
              style={{ display: "flex", gap: "var(--gap-controls)", alignItems: "flex-end" }}
              onSubmit={(e) => {
                e.preventDefault();
                if (name.trim() && !create.isPending) create.mutate();
              }}
            >
              <TextField
                id="new-project-name"
                label="New project"
                placeholder="e.g. Customer churn model"
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={200}
                style={{ flex: 1, maxWidth: "none" }}
              />
              <Button
                type="submit"
                variant="primary"
                disabled={!name.trim() || create.isPending}
              >
                {create.isPending ? "Creating…" : "Create project"}
              </Button>
            </form>
            {create.isError && (
              <Alert
                tone="danger"
                role="alert"
                style={{ marginTop: "var(--space-3)", maxWidth: "none" }}
              >
                {create.error instanceof Error
                  ? create.error.message
                  : "Couldn’t create the project."}
              </Alert>
            )}
          </Card>

          {projects.isLoading && (
            <p style={{ fontSize: "var(--text-support-size)", color: "var(--ink-muted)" }}>
              Loading projects…
            </p>
          )}

          {projects.isError && (
            <Card>
              <Alert tone="danger" role="alert" style={{ maxWidth: "none" }}>
                Couldn’t load your projects.
              </Alert>
              <Button
                type="button"
                variant="secondary"
                size="sm"
                style={{ marginTop: "var(--space-3)" }}
                onClick={() => void projects.refetch()}
              >
                Try again
              </Button>
            </Card>
          )}

          {projects.data && projects.data.length === 0 && (
            <Card>
              <p
                style={{
                  textAlign: "center",
                  fontSize: "var(--text-support-size)",
                  color: "var(--ink-muted)",
                  maxWidth: "none",
                }}
              >
                No projects yet — create your first one above.
              </p>
            </Card>
          )}

          {projects.data && projects.data.length > 0 && (
            /* The kit's table grammar: one container, full-width hairline row
               dividers, no zebra striping, and no shadow on a board. */
            <Card raised={false} style={{ padding: 0, overflow: "hidden" }}>
              {projects.data.map((project, i) => (
                <button
                  key={project.id}
                  type="button"
                  style={{
                    display: "flex",
                    gap: "var(--space-3)",
                    alignItems: "center",
                    justifyContent: "space-between",
                    width: "100%",
                    padding: "14px 16px",
                    border: 0,
                    borderTop: i ? "1px solid var(--line)" : 0,
                    background: "transparent",
                    textAlign: "left",
                    font: "inherit",
                    color: "inherit",
                    cursor: "pointer",
                    transition: "background var(--transition)",
                  }}
                  onClick={() => navigate(`/projects/${project.id}`)}
                >
                  <span style={{ display: "grid", gap: "2px" }}>
                    <span
                      style={{
                        fontFamily: "var(--font-data)",
                        fontSize: "var(--text-support-size)",
                        fontWeight: "var(--weight-medium)",
                        color: "var(--ink)",
                      }}
                    >
                      {project.name}
                    </span>
                    <span
                      style={{ fontSize: "var(--text-hint-size)", color: "var(--ink-faint)" }}
                    >
                      Created {formatDate(project.createdAt)}
                    </span>
                  </span>
                  <span
                    style={{
                      flexShrink: 0,
                      fontSize: "var(--text-hint-size)",
                      color: "var(--ink-muted)",
                    }}
                  >
                    {stageLabel(project)}
                  </span>
                </button>
              ))}
            </Card>
          )}
        </div>
      </main>
    </DsScope>
  );
}
