/** Central TanStack Query key factory. */
export const queryKeys = {
  me: () => ["me"] as const,
  projects: () => ["projects"] as const,
  session: (projectId: string) => ["session", projectId] as const,
  chatHistory: (id: string) => ["chatHistory", id] as const,
  workflow: (id: string) => ["workflow", id] as const,
  files: () => ["files"] as const,
  run: () => ["run"] as const,
  predict: () => ["predict"] as const,
  exploreData: (fileName: string) => ["exploreData", fileName] as const,
  featureExplanations: (datasetId: string) => ["featureExplanations", datasetId] as const,
  modelCard: (runId: string, candidateId: string) =>
    ["modelCard", runId, candidateId] as const,
  attentionRows: (runId: string, attribute: string, binKey: string) =>
    ["attentionRows", runId, attribute, binKey] as const,
  taskFramingProposal: (datasetId: string) => ["taskFramingProposal", datasetId] as const,
};
