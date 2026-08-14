/** Anonymous study entry — the app's only way in. One non-identifying question
 * — how familiar are you with ML — then start a session with no account.
 * Signing in happens via the cookie the backend sets, so success goes to the
 * dashboard. Guarded by PublicOnly (see router.tsx): re-submitting while signed
 * in would mint a second participant and orphan the first one's work.
 *
 * First page migrated to the Glamli design system: everything renders inside
 * <DsScope>, which scopes the DS tokens to this subtree. Two consequences to
 * know before editing:
 *   - No global classes here (.card, .btn, .muted…). --border-strong and
 *     --danger exist in both systems with different values, so a global class
 *     would silently resolve to DS colours. The absence of className is the
 *     proof this page is contained.
 *   - The DS ships one light palette, so this page stays light even with the
 *     app's dark toggle on. Intended, not a bug.
 */
import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router-dom";

import { startAnonymous, type MlExpertise } from "@/api/auth";
import { queryKeys } from "@/api/queryKeys";
import { Alert, Button, Card, DsScope, RadioGroup, TextArea } from "@/ds";

const ML_EXPERTISE_OPTIONS: { value: MlExpertise; label: string }[] = [
  {
    value: "beginner",
    label:
      "I’m new to machine learning. Explain terms and tell me why each step matters.",
  },
  {
    value: "intermediate",
    label: "I know the basics. Explain only the parts that affect my decision.",
  },
  {
    value: "advanced",
    label: "I’m comfortable with metrics, models, preprocessing, and evaluation.",
  },
];

export function WelcomeAnonymous() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const [mlExpertise, setMlExpertise] = useState<MlExpertise>("beginner");
  const [mlExperienceNote, setMlExperienceNote] = useState("");

  const submit = useMutation({
    mutationFn: () =>
      startAnonymous({
        mlExpertise,
        mlExperienceNote: mlExperienceNote.trim() || undefined,
      }),
    onSuccess: (user) => {
      queryClient.setQueryData(queryKeys.me(), user);
      navigate("/dashboard", { replace: true });
    },
  });

  const errorText =
    submit.error instanceof Error ? submit.error.message : "Couldn’t start the session.";

  return (
    <DsScope>
      <Card style={{ width: 680, maxWidth: "100%" }}>
        <p
          style={{
            marginBottom: "var(--space-2)",
            fontSize: 13,
            lineHeight: 1.2,
            fontWeight: 700,
            letterSpacing: "0.12em",
            color: "var(--ink-faint)",
          }}
        >
          GLAMLI
        </p>
        <h1
          style={{
            fontSize: 32,
            lineHeight: 1.1,
            fontWeight: 700,
            marginBottom: "var(--space-3)",
          }}
        >
          Let’s get started
        </h1>
        <p
          style={{
            marginBottom: "var(--space-6)",
            fontSize: 17,
            lineHeight: 1.55,
            color: "var(--ink-muted)",
          }}
        >
          This session is anonymous. No account or sign-up needed. We just ask about your
          ML background so the assistant can pitch its explanations at the right level.
        </p>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            if (!submit.isPending) submit.mutate();
          }}
          style={{ display: "grid", gap: "var(--space-4)" }}
        >
          <RadioGroup
            name="ml-expertise"
            legend="How familiar are you with machine learning?"
            options={ML_EXPERTISE_OPTIONS}
            value={mlExpertise}
            onChange={setMlExpertise}
            legendStyle={{ fontSize: 15, lineHeight: 1.4, fontWeight: 600 }}
            optionStyle={{ fontSize: 17, lineHeight: 1.45 }}
          />

          <TextArea
            id="ml-experience-note"
            label="What’s your experience with data or machine learning? (optional)"
            value={mlExperienceNote}
            onChange={(e) => setMlExperienceNote(e.target.value)}
            placeholder="e.g. courses, work projects, none"
            maxLength={500}
            rows={3}
            labelStyle={{ fontSize: 15, lineHeight: 1.4, fontWeight: 600 }}
            inputStyle={{ fontSize: 17, lineHeight: 1.45 }}
          />

          {submit.isError && (
            <Alert tone="danger" role="alert">
              {errorText}
            </Alert>
          )}

          <Button
            type="submit"
            variant="primary"
            disabled={submit.isPending}
            style={{ width: "100%", fontSize: 18, lineHeight: 1.2, fontWeight: 600, minHeight: 52 }}
          >
            {submit.isPending ? "Starting…" : "Start"}
          </Button>
        </form>
      </Card>
    </DsScope>
  );
}
