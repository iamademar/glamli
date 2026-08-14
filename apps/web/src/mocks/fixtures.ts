/**
 * Mock dataset fixtures and seed data, ported verbatim from
 * apps/web-prototype/data.jsx. Dev-only — never shipped to the study (the real
 * study loads assigned datasets via the backend).
 */
import type {
  AutomlStep,
  Fixture,
  ModelPlan,
  TestCase,
} from "@/api/types";

export const FILE_FIXTURES: Record<string, Fixture> = {
  customer_churn: {
    name: "customer_churn.csv",
    size: "847 KB",
    rows: 4271,
    cols: 9,
    blurb:
      "A customer subscription dataset with 4,271 rows and 9 columns. Each row represents one customer, including their tenure, monthly charges, contract type, and whether they churned. Looks like a binary classification problem.",
    columns: [
      { name: "customer_id", type: "categorical" },
      { name: "tenure_months", type: "numeric" },
      { name: "monthly_charges", type: "numeric" },
      { name: "contract_type", type: "categorical" },
      { name: "payment_method", type: "categorical" },
      { name: "support_tickets", type: "numeric" },
      { name: "avg_session_min", type: "numeric" },
      { name: "plan_tier", type: "categorical" },
      { name: "churned", type: "boolean" },
    ],
    preview: [
      ["C-1041", 14, 79.95, "Month-to-month", "Credit card", 3, 22.4, "Standard", "Yes"],
      ["C-1042", 62, 104.2, "Two year", "Bank transfer", 0, 41.7, "Premium", "No"],
      ["C-1043", 3, 49.5, "Month-to-month", "Mailed check", 5, 8.2, "Basic", "Yes"],
      ["C-1044", 38, 89.8, "One year", "Credit card", 1, 33.9, "Standard", "No"],
      ["C-1045", 27, 115.3, "Two year", "Credit card", 0, 52.1, "Premium", "No"],
      ["C-1046", 9, 62.4, "Month-to-month", "Electronic check", 4, 14.8, "Basic", "Yes"],
      ["C-1047", 49, 98.1, "Two year", "Bank transfer", 1, 38.6, "Premium", "No"],
      ["C-1048", 21, 71.2, "One year", "Credit card", 2, 26.3, "Standard", "No"],
      ["C-1049", 6, 54.8, "Month-to-month", "Mailed check", 6, 11.5, "Basic", "Yes"],
      ["C-1050", 55, 121.4, "Two year", "Bank transfer", 0, 47.9, "Premium", "No"],
    ],
  },
  support_tickets: {
    name: "support_tickets.csv",
    size: "212 KB",
    rows: 4019,
    cols: 4,
    blurb:
      "A support log with 4,019 rows and 4 columns. Each row counts how many tickets a customer filed and how they were resolved. Shares customer_id with the main dataset — looks like it can be joined.",
    columns: [
      { name: "customer_id", type: "categorical" },
      { name: "ticket_count", type: "numeric" },
      { name: "avg_resolution_hours", type: "numeric" },
      { name: "escalated", type: "boolean" },
    ],
    preview: [
      ["C-1041", 3, 14.2, "No"],
      ["C-1042", 0, 0, "No"],
      ["C-1043", 5, 22.8, "Yes"],
      ["C-1044", 1, 6.1, "No"],
      ["C-1045", 0, 0, "No"],
      ["C-1046", 4, 18.9, "No"],
      ["C-1047", 1, 8.4, "No"],
      ["C-1048", 2, 11.7, "No"],
      ["C-1049", 6, 31.5, "Yes"],
      ["C-1050", 0, 0, "No"],
    ],
  },
  sales_2023: {
    name: "sales_2023.csv",
    size: "512 KB",
    rows: 2840,
    cols: 5,
    blurb:
      "Sales data for 2023 — 2,840 rows, 5 columns: region, product, units, revenue, and the order date.",
    columns: [
      { name: "order_date", type: "categorical" },
      { name: "region", type: "categorical" },
      { name: "product", type: "categorical" },
      { name: "units", type: "numeric" },
      { name: "revenue", type: "numeric" },
    ],
    preview: [
      ["2023-01-04", "EU-North", "Premium", 4, 480.0],
      ["2023-01-04", "NA-West", "Basic", 1, 49.5],
      ["2023-01-05", "APAC", "Standard", 2, 159.8],
      ["2023-01-05", "EU-North", "Premium", 1, 120.0],
      ["2023-01-06", "NA-East", "Standard", 3, 239.7],
    ],
  },
  sales_2024: {
    name: "sales_2024.csv",
    size: "548 KB",
    rows: 3102,
    cols: 5,
    blurb: "Sales data for 2024 — 3,102 rows, same schema as 2023.",
    columns: [
      { name: "order_date", type: "categorical" },
      { name: "region", type: "categorical" },
      { name: "product", type: "categorical" },
      { name: "units", type: "numeric" },
      { name: "revenue", type: "numeric" },
    ],
    preview: [
      ["2024-01-02", "EU-North", "Premium", 5, 605.0],
      ["2024-01-02", "NA-West", "Basic", 2, 99.0],
      ["2024-01-03", "APAC", "Standard", 4, 319.6],
      ["2024-01-04", "EU-North", "Premium", 1, 121.0],
      ["2024-01-05", "NA-East", "Standard", 6, 479.4],
    ],
  },
  weather_2023: {
    name: "weather_2023.csv",
    size: "64 KB",
    rows: 365,
    cols: 4,
    blurb:
      "Daily weather observations for 2023 — 365 rows, 4 columns. No shared columns with the customer dataset.",
    columns: [
      { name: "date", type: "categorical" },
      { name: "temperature", type: "numeric" },
      { name: "rainfall", type: "numeric" },
      { name: "humidity", type: "numeric" },
    ],
    preview: [
      ["2023-01-01", 12.4, 0.0, 71],
      ["2023-01-02", 11.8, 2.1, 79],
      ["2023-01-03", 9.2, 5.3, 88],
      ["2023-01-04", 7.5, 0.0, 64],
      ["2023-01-05", 10.1, 1.8, 73],
    ],
  },
};

/** Back-compat alias — some legacy reads look at DATASET.*. */
export const DATASET = FILE_FIXTURES.customer_churn;

export const INITIAL_ASSUMPTIONS: Record<string, string[]> = {
  customer_id: ["Unique identifier for each customer — shared across our data sources."],
  tenure_months: [
    "How many months the customer has been subscribed.",
    "Likely a strong predictor — long-tenured customers tend to stay.",
  ],
  monthly_charges: [
    "What the customer pays per month, in dollars.",
    "Higher charges may correlate with churn if value isn't perceived.",
  ],
  contract_type: [
    "Length of the customer's contract commitment.",
    "Month-to-month customers historically churn more than annual.",
  ],
  payment_method: [
    "How the customer pays each cycle.",
    "Electronic check users have shown higher churn in similar datasets.",
  ],
  support_tickets: [
    "Number of support tickets opened in the last 90 days.",
    "Frustration signal — many tickets often precedes churn.",
  ],
  avg_session_min: [
    "Average minutes spent in-product per session.",
    "Engagement proxy; lower values suggest disengagement.",
  ],
  plan_tier: [
    "Subscription tier (Basic, Standard, Premium).",
    "Premium users often have stickier usage patterns.",
  ],
  churned: [
    "The target column — did this customer cancel?",
    "Yes/No target. This is what the model should predict.",
  ],
  ticket_count: [
    "Total support tickets this customer has logged across all time.",
    "High counts often pair with churn — repeated friction with the product.",
  ],
  avg_resolution_hours: [
    "Average time, in hours, between a ticket being opened and closed.",
    "Slow resolutions can erode customer satisfaction over time.",
  ],
  escalated: [
    "Whether any of this customer's tickets were escalated to a senior agent.",
    "Yes/No flag — escalations usually signal an unresolved or serious issue.",
  ],
  date: [
    "The calendar day this observation was recorded.",
    "Used to align weather conditions with customer activity on the same day.",
  ],
  temperature: [
    "Daily average temperature, in degrees Celsius.",
    "Possible driver of seasonal demand — extreme temperatures may push usage up or down.",
  ],
  rainfall: [
    "Total daily precipitation, in millimetres.",
    "Wet days may correlate with indoor activity and different engagement patterns.",
  ],
  humidity: [
    "Daily average relative humidity, as a percentage.",
    "Comfort proxy — high humidity often coincides with longer indoor sessions.",
  ],
};

export const INITIAL_TEST_CASES: TestCase[] = [
  {
    id: 1,
    name: "Long-tenured, low charges",
    inputs: {
      tenure_months: 48,
      monthly_charges: 65,
      contract_type: "Two year",
      support_tickets: 0,
      avg_session_min: 38,
    },
    expected: "No",
    predicted: "No",
    confidence: 0.94,
  },
  {
    id: 2,
    name: "New customer, many tickets",
    inputs: {
      tenure_months: 4,
      monthly_charges: 88,
      contract_type: "Month-to-month",
      support_tickets: 5,
      avg_session_min: 9,
    },
    expected: "Yes",
    predicted: "Yes",
    confidence: 0.89,
  },
  {
    id: 3,
    name: "Premium, mid-tenure",
    inputs: {
      tenure_months: 18,
      monthly_charges: 110,
      contract_type: "One year",
      support_tickets: 1,
      avg_session_min: 31,
    },
    expected: "No",
    predicted: "No",
    confidence: 0.78,
  },
];

export const AUTOML_STEPS: AutomlStep[] = [
  { label: "Profiling data and detecting types", t: 1200 },
  { label: "Generating data preparation plan", t: 1600 },
  { label: "Training candidate models", t: 3500 },
  { label: "Hyperparameter optimization (32 trials)", t: 3000 },
  { label: "Evaluating on hold-out set", t: 1400 },
  { label: "Selecting best model", t: 800 },
];

export const MODEL_PLANS: ModelPlan[] = [
  { name: "GradientBoostingClassifier", score: 0.847, time: "12s", best: true },
  { name: "RandomForestClassifier", score: 0.831, time: "8s" },
  { name: "XGBoostClassifier", score: 0.829, time: "14s" },
  { name: "LogisticRegression", score: 0.792, time: "2s" },
  { name: "LightGBMClassifier", score: 0.838, time: "9s" },
  { name: "KNeighborsClassifier", score: 0.741, time: "4s" },
];
