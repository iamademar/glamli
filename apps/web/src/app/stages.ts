/** The five workflow stages and their route mapping (master §5.1).
 *
 * Stage routes are nested under the active project (`/projects/:id/upload`…),
 * so building a stage path needs the project id (`pathForStage`), while
 * resolving the stage from a pathname (`stageFromPath`) just looks at the
 * segment after the project prefix.
 */

export interface StageDef {
  num: number;
  key: string;
  title: string;
  short: string;
  /** Path segment under /projects/:projectId (e.g. "upload"). */
  segment: string;
}

export const STAGES: StageDef[] = [
  { num: 1, key: "upload", title: "Data upload", short: "Upload", segment: "upload" },
  { num: 2, key: "domain", title: "Domain knowledge", short: "Domain", segment: "domain" },
  { num: 3, key: "setup", title: "Architecture setup", short: "Setup", segment: "setup" },
  { num: 4, key: "run", title: "AutoML execution", short: "Run", segment: "run" },
  { num: 5, key: "predict", title: "Predict on a row", short: "Predict", segment: "predict" },
];

/** Absolute path of a stage inside a project. */
export function pathForStage(projectId: string, stageNum: number): string {
  const segment = STAGES.find((s) => s.num === stageNum)?.segment ?? "upload";
  return `/projects/${projectId}/${segment}`;
}

/** Resolve the current stage number from a pathname (Explore counts as Upload). */
export function stageFromPath(pathname: string): number {
  const rest = pathname.replace(/^\/projects\/[^/]+/, "");
  if (rest.startsWith("/upload")) return 1;
  if (rest.startsWith("/domain")) return 2;
  if (rest.startsWith("/setup")) return 3;
  if (rest.startsWith("/run")) return 4;
  if (rest.startsWith("/predict")) return 5;
  return 1;
}

/** Resolve a stage number from a server stage key (upload..predict; complete→5). */
export function stageNumberOf(stageKey: string): number {
  const found = STAGES.find((s) => s.key === stageKey);
  if (found) return found.num;
  // `complete` is terminal — treat it as the furthest visible stage (Predict).
  return stageKey === "complete" ? 5 : 1;
}

/** Resolve a server stage key from a stage number (the inverse of stageNumberOf). */
export function stageKeyOf(stageNum: number): string {
  const found = STAGES.find((s) => s.num === stageNum);
  return found ? found.key : "upload";
}
