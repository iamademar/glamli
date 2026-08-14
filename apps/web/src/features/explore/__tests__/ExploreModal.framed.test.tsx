/**
 * ExploreModal — the two layouts.
 *
 * Passing a `title` opts into the *framed* layout (a pinned `.modal-header` bar + optional
 * footer, matching the /setup editor modals); passing none keeps the original floating `×`.
 * Three callers rely on the default (ColumnModal, TileModal, PredictPreview), so the opt-in
 * has to stay genuinely opt-in — that is what these guard.
 */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { ExploreModal } from "../ExploreModal";

describe("ExploreModal layouts", () => {
  it("keeps the floating close button when no title is given", () => {
    render(
      <ExploreModal onClose={vi.fn()} ariaLabel="Plain">
        <p>body</p>
      </ExploreModal>,
    );

    expect(document.querySelector(".xp-modal-close")).not.toBeNull();
    expect(document.querySelector(".modal-header")).toBeNull();
    // The panel itself scrolls in this layout — no separate scroll container.
    expect(document.querySelector(".xp-modal--framed")).toBeNull();
    expect(document.querySelector(".xp-modal-scroll")).toBeNull();
  });

  it("renders a framed header bar and footer when a title is given", () => {
    render(
      <ExploreModal
        onClose={vi.fn()}
        ariaLabel="Framed"
        title={<span>My title</span>}
        footer={<div className="modal-footer">the footer</div>}
      >
        <p>body</p>
      </ExploreModal>,
    );

    expect(document.querySelector(".modal-header")).not.toBeNull();
    expect(screen.getByText("My title")).toBeInTheDocument();
    expect(screen.getByText("the footer")).toBeInTheDocument();
    // The floating × is replaced by the header bar's ghost close button.
    expect(document.querySelector(".xp-modal-close")).toBeNull();
    expect(screen.getByRole("button", { name: "Close" })).toBeInTheDocument();
    // Only the body scrolls, so the header/footer stay pinned.
    expect(document.querySelector(".xp-modal--framed")).not.toBeNull();
    expect(document.querySelector(".xp-modal-scroll")).not.toBeNull();
  });

  it("closes from the framed header's close button", () => {
    const onClose = vi.fn();
    render(
      <ExploreModal onClose={onClose} ariaLabel="Framed" title="T">
        <p>body</p>
      </ExploreModal>,
    );

    screen.getByRole("button", { name: "Close" }).click();
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
