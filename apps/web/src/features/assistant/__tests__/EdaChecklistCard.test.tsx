/**
 * EdaChecklistCard — the four EDA questions with live ✓/!/○ statuses read from
 * the checklist store, fact lines, and link buttons that deep-link into the
 * matching Explore tab (`?tab=`; link values are tab ids, so relationships
 * lands on the Technical view tab).
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { EdaChecklist } from "@/api/edaChecklists";
import { useEdaChecklistStore } from "@/store/edaChecklistStore";

import { EdaChecklistCard } from "../EdaChecklistCard";

const emit = vi.fn();
vi.mock("@/lib/telemetryClient", () => ({
  emit: (...a: unknown[]) => emit(...a),
}));

const CARD: EdaChecklist = {
  version: 1,
  datasetId: "ds1",
  fileName: "bank-full.csv",
  intro: "See if you can answer these four questions about `bank-full.csv`:",
  items: [
    {
      key: "contents",
      question: "What information is in the dataset?",
      facts: [
        "You can answer by checking whether:",
        "there are 45,211 rows and 17 columns",
        "the target column is `y`",
      ],
      attention: false,
      link: "overview",
    },
    {
      key: "trust",
      question: "Is the data quality good?",
      facts: ["You can answer by checking whether:", "there are no missing values"],
      attention: true,
      link: "preview",
    },
    {
      key: "fields",
      question: "What does each column look like?",
      facts: [
        "You can answer by checking whether each field's values look the way you'd expect.",
      ],
      attention: false,
      link: "visualization",
    },
    {
      key: "relationships",
      question: "How are the columns connected?",
      facts: [],
      attention: false,
      link: "technical",
    },
  ],
};

function ExploreProbe() {
  const location = useLocation();
  return <div data-testid="explore-probe">{location.search}</div>;
}

function renderCard(card: EdaChecklist = CARD) {
  return render(
    <MemoryRouter initialEntries={["/projects/p1/upload"]}>
      <Routes>
        <Route path="/projects/:projectId/upload" element={<EdaChecklistCard card={card} />} />
        <Route path="/projects/:projectId/upload/explore" element={<ExploreProbe />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  useEdaChecklistStore.getState().reset();
  emit.mockReset();
});

describe("EdaChecklistCard", () => {
  it("renders the intro, all four questions, and their facts", () => {
    renderCard();
    expect(screen.getByText(/answer these four questions/)).toBeTruthy();
    expect(screen.getByText(/What information is in the dataset\?/)).toBeTruthy();
    expect(screen.getByText(/Is the data quality good\?/)).toBeTruthy();
    expect(screen.getByText(/What does each column look like\?/)).toBeTruthy();
    expect(screen.getByText(/How are the columns connected\?/)).toBeTruthy();
    expect(screen.getByText(/there are 45,211 rows and 17 columns/)).toBeTruthy();
  });

  it("renders check items as bullets under the lead-in, standalone facts as plain lines", () => {
    const { container } = renderCard();
    // Q1 has a lead-in ("…checking whether:") → its two checks become <li> bullets.
    const lists = container.querySelectorAll(".eda-fact-list");
    expect(lists.length).toBe(2); // Q1 + Q2 each open a bulleted list
    expect(lists[0].querySelectorAll("li")).toHaveLength(2); // Q1's two checks
    expect(lists[1].querySelectorAll("li")).toHaveLength(1); // Q2's one check
    // The lead-in itself is a plain header (in .eda-fact-lead), not a bullet.
    const lead = screen.getAllByText(/You can answer by checking whether:/)[0];
    expect(lead.closest(".eda-fact-lead")).not.toBeNull();
    expect(lead.closest(".eda-fact-list")).toBeNull();
    // Q3's single sentence (no lead-in colon) is not inside a bulleted list.
    const q3 = screen.getByText(/each field's values look the way you'd expect/);
    expect(q3.closest(".eda-fact-list")).toBeNull();
  });

  it("shows ! for attention items, ○ for untouched, and ✓ once visited", () => {
    renderCard();
    // trust starts as "!" (attention), the rest as "○".
    expect(screen.getByLabelText("Needs your attention")).toBeTruthy();
    expect(screen.getAllByLabelText("Not started")).toHaveLength(3);
    expect(screen.queryByLabelText("Reviewed")).toBeNull();
  });

  it("reads ✓ ticks live from the checklist store", () => {
    useEdaChecklistStore.getState().markVisited("ds1", "contents");
    useEdaChecklistStore.getState().markVisited("ds1", "trust"); // clears the "!"
    renderCard();
    expect(screen.getAllByLabelText("Reviewed")).toHaveLength(2);
    expect(screen.queryByLabelText("Needs your attention")).toBeNull();
  });

  it("ignores another dataset's progress", () => {
    useEdaChecklistStore.getState().markVisited("other_ds", "contents");
    renderCard();
    expect(screen.queryByLabelText("Reviewed")).toBeNull();
  });

  it("navigates to the Explore tab for an item and emits item_opened", () => {
    renderCard();
    fireEvent.click(screen.getByText("Review data quality →"));
    const probe = screen.getByTestId("explore-probe");
    expect(probe.textContent).toContain("file=bank-full.csv");
    expect(probe.textContent).toContain("tab=preview");
    expect(emit).toHaveBeenCalledWith(
      "eda_checklist.item_opened",
      { item: "trust", datasetId: "ds1" },
      { stage: "upload", entityId: "ds1" },
    );
  });

  it("deep-links the relationships item to the Technical view tab (tab=technical)", () => {
    renderCard();
    fireEvent.click(screen.getByText("Explore relationships →"));
    const probe = screen.getByTestId("explore-probe");
    expect(probe.textContent).toContain("tab=technical");
    expect(probe.textContent).not.toContain("tech=1");
  });
});
