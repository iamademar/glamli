/**
 * The chat composer's affordance copy: the placeholder, the send hint, and the
 * point-and-ask toggle beneath the box. The long hint sentence that used to explain
 * point-and-ask was dropped as too verbose for the narrow panel; the toggle's own
 * visible "Click and ask" label carries that discoverability instead, which is why the
 * label and its placement in the hints row are pinned here.
 */
import { describe, expect, it } from "vitest";
import { screen } from "@testing-library/react";

import { renderWithProviders } from "@/test/renderWithProviders";

import { ChatPanel } from "../ChatPanel";

function renderPanel() {
  return renderWithProviders(<ChatPanel />, { route: "/projects/p1/upload" });
}

describe("ChatPanel composer copy", () => {
  it("shows a placeholder short enough not to be clipped in the panel", () => {
    renderPanel();
    const box = screen.getByPlaceholderText(/ask about anything on this page/i);
    expect(box).toBeInTheDocument();
    // The composer is a one-row textarea in a 520px panel; a long placeholder would
    // visually truncate, which is why the full explanation lives in the hint below.
    const placeholder = box.getAttribute("placeholder") ?? "";
    expect(placeholder.length).toBeLessThanOrEqual(40);
  });

  it("keeps the send hint beneath the composer", () => {
    renderPanel();
    const hints = document.querySelector(".composer-hints");
    expect(hints).not.toBeNull();
    expect(hints!.textContent ?? "").toMatch(/press .*enter.* to send/i);
  });

  it("puts the point-and-ask toggle in the hints row with a visible label", () => {
    renderPanel();
    // Placement is the point: in the hints row below the box, not the icon row inside it.
    const toggle = document.querySelector(".composer-hints .ask-toggle");
    expect(toggle).not.toBeNull();
    expect(toggle!.textContent ?? "").toMatch(/click and ask/i);
    // The visible text must be the accessible name, so no aria-label may override it.
    expect(toggle!.getAttribute("aria-label")).toBeNull();
    expect(screen.getByRole("button", { name: /click and ask/i })).toBe(toggle);
  });

  it("keeps the copy free of em-dashes", () => {
    renderPanel();
    const box = screen.getByPlaceholderText(/ask about anything on this page/i);
    const hints = document.querySelector(".composer-hints")?.textContent ?? "";
    const askButton = screen.getByRole("button", { name: /click and ask/i });
    for (const text of [
      box.getAttribute("placeholder") ?? "",
      hints,
      askButton.getAttribute("aria-label") ?? "",
      askButton.getAttribute("title") ?? "",
    ]) {
      expect(text).not.toContain("—");
    }
  });
});
