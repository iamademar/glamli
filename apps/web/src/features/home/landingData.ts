/**
 * Content for the public landing page, lifted from the design's `DCLogic` class
 * (Claude Design project 84ed3185-9ff5-4062-a427-a18bb975ee8b, file
 * "Glamli Landing Page.dc.html") on 2026-08-14.
 *
 * Kept out of HomePage.tsx because it is prose, not layout: the page reads as
 * structure when the copy lives here, and re-syncing against the design means
 * diffing one file rather than picking strings out of JSX.
 *
 * None of this is fetched. The datasets are illustrative examples of the three
 * task types GLAMLI supports, not a live catalogue — the real ones arrive when
 * a user uploads a CSV.
 */

export type DatasetKey = "classification" | "clustering" | "regression";

export interface DatasetColumn {
  name: string;
  type: string;
  description: string;
  /** Marks the column the model predicts. Clustering datasets have none. */
  isTarget?: boolean;
}

export interface Dataset {
  key: DatasetKey;
  /** Task-type label, shown both in the task list and the preview card. */
  type: string;
  /** Task-list row heading — a question, in the user's language. */
  title: string;
  /** Task-list row body. */
  taskDescription: string;
  name: string;
  source: string;
  description: string;
  /** Row count, column count, target — rendered as chips. */
  meta: readonly string[];
  /** Bolded lead of the closing note; the body follows in normal weight. */
  noteLead: string;
  noteBody: string;
  columns: readonly DatasetColumn[];
}

export const DATASETS: Readonly<Record<DatasetKey, Dataset>> = {
  classification: {
    key: "classification",
    type: "Classification",
    title: "Who will subscribe?",
    taskDescription: "Predict whether a bank customer will subscribe to a term deposit.",
    name: "Bank Marketing",
    source: "UCI",
    description:
      "Marketing campaign data from a Portuguese bank. Use customer and campaign information to predict term-deposit subscriptions.",
    meta: ["45,211 rows", "17 columns", "Target: y"],
    noteLead: "What GLAMLI will do:",
    noteBody:
      "learn from previous outcomes and predict whether a customer will subscribe.",
    columns: [
      { name: "age", type: "Number", description: "Customer's age" },
      { name: "job", type: "Category", description: "Type of occupation" },
      { name: "balance", type: "Number", description: "Average yearly account balance" },
      { name: "housing", type: "Yes / No", description: "Whether the customer has a housing loan" },
      { name: "campaign", type: "Number", description: "Number of contacts during this campaign" },
      { name: "duration", type: "Number", description: "Duration of the most recent contact" },
      { name: "y", type: "Yes / No", description: "Whether the customer subscribed", isTarget: true },
    ],
  },
  clustering: {
    key: "clustering",
    type: "Clustering",
    title: "What types of customers are there?",
    taskDescription: "Find groups of wholesale customers with similar purchasing behaviour.",
    name: "Wholesale Customers",
    source: "UCI",
    description:
      "Annual spending by customers of a wholesale distributor across several product categories.",
    meta: ["440 rows", "8 columns", "No target"],
    noteLead: "No target column.",
    noteBody:
      "GLAMLI will look for customers with similar spending patterns and identify useful groups.",
    columns: [
      { name: "Fresh", type: "Number", description: "Annual spend on fresh products" },
      { name: "Milk", type: "Number", description: "Annual spend on milk products" },
      { name: "Grocery", type: "Number", description: "Annual spend on grocery products" },
      { name: "Frozen", type: "Number", description: "Annual spend on frozen products" },
      { name: "Detergents", type: "Number", description: "Annual spend on detergents and paper" },
      { name: "Delicatessen", type: "Number", description: "Annual spend on delicatessen products" },
    ],
  },
  regression: {
    key: "regression",
    type: "Regression",
    title: "How fuel-efficient will this car be?",
    taskDescription:
      "Estimate a car's fuel efficiency from its engine, weight and other characteristics.",
    name: "Auto MPG",
    source: "UCI",
    description:
      "Vehicle specifications and measured fuel efficiency for cars produced across several model years.",
    meta: ["398 rows", "8 columns", "Target: mpg"],
    noteLead: "What GLAMLI will do:",
    noteBody:
      "learn the relationship between vehicle characteristics and predict a numeric MPG value.",
    columns: [
      { name: "cylinders", type: "Number", description: "Number of engine cylinders" },
      { name: "displacement", type: "Number", description: "Engine displacement" },
      { name: "horsepower", type: "Number", description: "Engine horsepower" },
      { name: "weight", type: "Number", description: "Vehicle weight" },
      { name: "acceleration", type: "Number", description: "Acceleration measurement" },
      { name: "model_year", type: "Number", description: "Vehicle model year" },
      { name: "mpg", type: "Number", description: "Miles per gallon", isTarget: true },
    ],
  },
};

/** Task-list order. Object key order is not a contract; this is. */
export const DATASET_ORDER: readonly DatasetKey[] = [
  "classification",
  "clustering",
  "regression",
];

export const REGISTERS = ["Beginner", "Intermediate", "Expert"] as const;
export type Register = (typeof REGISTERS)[number];

/**
 * The same finding — a model at 87% that loses to the majority-class baseline —
 * told three ways. This is the product's central claim, so the landing page
 * demonstrates it rather than describing it.
 *
 * `segments` render inline; `underline` marks the phrases the design draws a
 * dashed rule beneath, and `mono` the code-set chip in the expert variant.
 */
export interface RegisterSegment {
  text: string;
  underline?: boolean;
  mono?: boolean;
}

export const REGISTER_COPY: Readonly<Record<Register, readonly RegisterSegment[]>> = {
  Beginner: [
    { text: "This model scores " },
    { text: "87%", underline: true },
    { text: ". But " },
    { text: 'always guessing "no" scores 88%', underline: true },
    { text: ". GLAMLI " },
    { text: "warns you when a model can't beat a simple guess", underline: true },
    { text: "." },
  ],
  Intermediate: [
    { text: "87% is below the 88.3% majority baseline", underline: true },
    { text: ". The model is " },
    { text: "likely missing the subscribers", underline: true },
    { text: ". GLAMLI flags it and " },
    { text: "shows recall", underline: true },
    { text: "." },
  ],
  Expert: [
    { text: "87% < ZeroR (88.3%)", mono: true, underline: true },
    { text: ". GLAMLI flags " },
    { text: "sub-baseline accuracy", underline: true },
    { text: " and reports " },
    { text: "minority-class recall", underline: true },
    { text: "." },
  ],
};

/** Plain-language definitions, so the figures below can use the terms freely. */
export const GLOSSARY: readonly { term: string; body: string }[] = [
  {
    term: "WEKA",
    body: "A long-established Java machine-learning library. It does all the actual model training and scoring — the AI never invents results.",
  },
  {
    term: "MCP",
    body: "Model Context Protocol, an emerging standard for letting an AI assistant call approved software tools. Here it exposes 48 WEKA operations.",
  },
  {
    term: "Agent role",
    body: "One narrowly-scoped AI job, such as proposing an experiment plan or explaining results. GLAMLI has seven, each with different permissions.",
  },
  {
    term: "The five stages",
    body: "The user journey: Upload → Domain → Setup → Run → Predict. Each stage activates only the agent roles it needs.",
  },
];

/**
 * A bullet under an architecture figure: a bolded claim, then its explanation.
 * `code` spans render in the data face — they name real identifiers.
 */
export interface FigureBullet {
  lead: string;
  body: readonly RegisterSegment[];
}

export interface ArchitectureFigure {
  id: string;
  kicker: string;
  title: string;
  intro: string;
  src: string;
  alt: string;
  bullets: readonly FigureBullet[];
  source: string;
}

export const FIGURES: readonly ArchitectureFigure[] = [
  {
    id: "governance",
    kicker: "Figure 1 · Security & permissions",
    title: "How the AI's tool access is restricted",
    intro:
      "Giving a language model access to a machine-learning engine raises an obvious question: what stops it doing something it shouldn't? This diagram is the answer. Rather than one AI with broad access, GLAMLI runs seven separate roles, and each one can call only the specific tools its job requires.",
    src: "/architecture-governance.svg",
    alt: "GLAMLI agent tool-governance architecture",
    bullets: [
      {
        lead: "Least-privilege access, applied per role.",
        body: [
          {
            text: " The agent that explains results can only read diagnostic charts; the agent that plans experiments can only list available algorithms. Neither can train, delete, or modify anything.",
          },
        ],
      },
      {
        lead: "Two roles get no tools whatsoever.",
        body: [
          {
            text: " The model card and error recovery agents work purely from data the system already verified and stored, so they cannot introduce unverified claims.",
          },
        ],
      },
      {
        lead: "Three tools are permanently blocked",
        body: [
          { text: " (" },
          { text: "NEVER_ALLOWED", mono: true },
          {
            text: ") because they expose file paths. A startup check crashes the application if a future code change ever grants one — the rule is enforced by the system, not by convention.",
          },
        ],
      },
      {
        lead: "File uploads bypass the AI entirely.",
        body: [
          {
            text: " The backend handles uploads itself using a server-controlled path, shown as the dashed line routing around both the AI layer and the tool layer.",
          },
        ],
      },
    ],
    source: "apps/api/app/agents/roles.py · apps/api/app/worker.py",
  },
  {
    id: "topology",
    kicker: "Figure 2 · Infrastructure",
    title: "How it runs in production, affordably",
    intro:
      "A student research project cannot afford to leave a 4 GB Java service running around the clock. This diagram shows the deployed system on Azure and the cost and reliability decisions built into it — including one hard platform limit that shaped the whole design.",
    src: "/architecture-topology.svg",
    alt: "GLAMLI deployed topology on Azure",
    bullets: [
      {
        lead: "Only one service is reachable from the internet.",
        body: [
          {
            text: " Both machine-learning services are internal-only, so they cannot be reached directly from a browser — reducing the exposed surface to a single entry point.",
          },
        ],
      },
      {
        lead: "The two expensive services shut down when idle",
        body: [
          {
            text: " (scale-to-zero). Because a cold restart would otherwise leave the user waiting, the app fires a warm-up call the moment someone opens the upload screen, hiding the delay behind work the user is already doing.",
          },
        ],
      },
      {
        lead: "The database is the job queue.",
        body: [
          { text: " Using PostgreSQL row locking (" },
          { text: "FOR UPDATE SKIP LOCKED", mono: true },
          {
            text: ") to hand each job to exactly one worker removed the need for Redis or Celery — one less service to deploy, secure and pay for.",
          },
        ],
      },
      {
        lead: "A fixed platform limit drove a design decision.",
        body: [
          {
            text: " Azure caps requests at roughly 240 seconds and the value cannot be changed, so the app's own timeout is pinned just below it at 230 seconds. That way a slow job fails with a useful error the recovery agent can act on, instead of an opaque gateway timeout.",
          },
        ],
      },
    ],
    source: "apps/api/app/config.py · compose.yaml",
  },
  {
    id: "journey",
    kicker: "Figure 3 · Application flow",
    title: "What happens across a user's session",
    intro:
      "Because this software backs a research study, results have to be reproducible and auditable — a participant's run must be explainable months later. This diagram follows a session from upload to prediction, and opens up the training step to show where the AI stops and deterministic code takes over.",
    src: "/architecture-journey.svg",
    alt: "GLAMLI five-stage participant journey",
    bullets: [
      {
        lead: "The AI proposes; it never executes.",
        body: [
          {
            text: " Agents suggest a plan the user reviews and confirms, but the training pipeline itself is ordinary code with no language model in the loop — so the same inputs always produce the same results.",
          },
        ],
      },
      {
        lead: "Progress streams live to the browser",
        body: [
          {
            text: " as each named step completes, so a run that takes minutes shows continuous feedback instead of a spinner.",
          },
        ],
      },
      {
        lead: "Data preparation is bundled into the model",
        body: [
          { text: " (WEKA's " },
          { text: "FilteredClassifier", mono: true },
          {
            text: "). This guarantees the exact same transformations run at training and at prediction time — a classic source of silently wrong results, closed off by construction.",
          },
        ],
      },
      {
        lead: "Automatic error recovery is capped in code:",
        body: [
          {
            text: " at most one retry per operation and two per run. The AI diagnoses what went wrong, but it cannot decide to keep retrying — that limit is enforced outside the model.",
          },
        ],
      },
    ],
    source:
      "apps/web/src/app/stages.ts · apps/api/app/services/executor.py · apps/api/app/worker.py",
  },
];

export const TECH_CHIPS: readonly string[] = [
  "Next.js",
  "TypeScript",
  "FastAPI",
  "Python",
  "LangChain",
  "MCP",
  "Docker Compose",
  "Azure",
];

export const LINKS = {
  repo: "https://github.com/iamademar/glamli",
  writeUp: "https://blog.ademartutor.com",
  cv: "https://www.ademartutor.com/",
} as const;
