# packages/

Shared code that more than one app/service depends on. Keeping these as explicit
packages is what stops the frontend and backend from drifting apart.

- **contracts/** — The API contract. FastAPI emits OpenAPI; a generator produces
  TypeScript types consumed by `apps/web`. The agent structured-output schemas
  (Pydantic models from master §5: `ProblemSpecification`, `DataFinding`,
  `ExperimentPlan`, `ModelReport`, `UserExplanation`, `RecoveryDecision`,
  `ExpertiseAssessment`, `SatisfactionAssessment`) live alongside, with a single
  source of truth. See plan 01.

- **study-events/** — The canonical research telemetry event schema (master §11).
  ~60 event names (`stage.entered`, `agent.completed`, `mcp.tool_succeeded`,
  `expertise.assessment_created`, `satisfaction.direct_rating_recorded`, …) plus
  the envelope (`eventId`, `participantCode`, `studySessionId`, `stage`,
  `agentRole`, `clientTimestamp`, …). Both web and api import from here so an
  event name never exists in two slightly different forms.

- **test-fixtures/** — Fixed dataset summaries and frozen transcripts used by the
  machine-checkable agent tests and the SPUR evaluator tests (master §18).
