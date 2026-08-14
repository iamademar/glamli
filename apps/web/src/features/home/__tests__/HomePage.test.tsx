/**
 * The public landing page. Two things are worth protecting here: the calls to
 * action point at whichever door actually applies to the visitor, and the two
 * interactive demos (explanation register, dataset picker) really do swap their
 * content rather than just looking like they might.
 *
 * Queries go through roles and accessible names only — never a class or a
 * style — so these survive the page being restyled. Note vitest runs with
 * `css: false`, so nothing here can assert on the design system's visual layer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { renderWithProviders } from "@/test/renderWithProviders";

const fetchMe = vi.fn();
vi.mock("@/api/auth", () => ({
  fetchMe: () => fetchMe(),
}));

import { HomePage } from "@/features/home/HomePage";
import { REGISTERS } from "@/features/home/landingData";

const USER = { id: "user_1", email: null, name: null, createdAt: "2026-07-03" };

/** One hidden measuring copy per register; the visible copy sits on top. */
const REGISTER_COUNT = REGISTERS.length;

beforeEach(() => {
  fetchMe.mockReset();
  // Default visitor: signed out.
  fetchMe.mockRejectedValue(new Error("unauthenticated"));
});

afterEach(() => {
  vi.restoreAllMocks();
});

/** The hero's primary call to action, by its accessible name. */
function launchCta() {
  return screen.getByRole("link", { name: /launch demo — no signup/i });
}

describe("HomePage", () => {
  it("leads with what the product is", async () => {
    renderWithProviders(<HomePage />);

    expect(
      await screen.findByRole("heading", { level: 1, name: /machine learning, explained as you go/i }),
    ).toBeInTheDocument();
  });

  it("sends a signed-out visitor to the anonymous start form", async () => {
    renderWithProviders(<HomePage />);

    await screen.findByRole("heading", { level: 1 });
    expect(launchCta()).toHaveAttribute("href", "/welcome");
  });

  it("sends a signed-in user to their projects", async () => {
    fetchMe.mockResolvedValue(USER);
    renderWithProviders(<HomePage />);

    await waitFor(() => expect(launchCta()).toHaveAttribute("href", "/dashboard"));
  });

  it("retells the same finding when the register changes", async () => {
    const user = userEvent.setup();
    renderWithProviders(<HomePage />);
    await screen.findByRole("heading", { level: 1 });

    /*
     * All three variants stay mounted — they share one grid cell so the block
     * keeps the tallest one's height and switching never reflows the page. So
     * "showing" is about presentation, not presence: the inactive copies are
     * aria-hidden and transparent. `presented` mirrors what a screen reader
     * would announce and what a sighted reader can see.
     */
    const presented = (pattern: RegExp) =>
      screen
        .queryAllByText(pattern)
        .some((el) => el.closest("[aria-hidden='true']") === null);

    // Beginner avoids the jargon entirely.
    expect(presented(/always guessing "no" scores 88%/i)).toBe(true);
    expect(presented(/ZeroR/)).toBe(false);

    await user.click(screen.getByRole("button", { name: "Expert" }));

    expect(presented(/ZeroR/)).toBe(true);
    expect(presented(/always guessing "no" scores 88%/i)).toBe(false);
  });

  /**
   * The three variants are 2 or 3 lines depending on both register and
   * container width, so switching used to collapse the block by ~28px and jerk
   * everything below it upward. They now share a single grid cell, which sizes
   * to the tallest. jsdom computes no layout, so this pins the mechanism.
   */
  it("keeps every register variant in one grid cell so switching never reflows", async () => {
    renderWithProviders(<HomePage />);
    await screen.findByRole("heading", { level: 1 });

    // Selected structurally: the copy is split across <span> segments for the
    // dashed underlines, so no single element holds a whole variant's text.
    // Each register's text appears twice — once in a hidden measuring copy and
    // once in the visible one — so anchor on the visible copy. Selected by tag
    // as well as class: the dataset card is also a .glamli-home-panel, and only
    // the register copy is a <p>.
    const cell = (
      document.querySelector("p.glamli-home-panel") as HTMLElement
    ).parentElement as HTMLElement;
    const layers = [...cell.children] as HTMLElement[];

    // One hidden measuring copy per register, plus the single visible copy.
    expect(layers).toHaveLength(REGISTER_COUNT + 1);
    for (const p of layers) expect(p.style.gridArea).toBe("1 / 1");
    // Every measuring copy is hidden from assistive tech, so a screen reader
    // hears one claim rather than four contradictory ones.
    expect(layers.filter((p) => p.getAttribute("aria-hidden") === "true")).toHaveLength(
      REGISTER_COUNT,
    );
  });

  /*
   * The entrance animation lives in homeMotion.css and vitest runs with
   * `css: false`, so none of it is observable here — no keyframes, no delays,
   * no computed transform. What these pin is the wiring the CSS hangs off: the
   * class lands on the right element, and only there. The animation itself is
   * verified in a browser.
   */
  it("animates only the visible register copy", async () => {
    const user = userEvent.setup();
    renderWithProviders(<HomePage />);
    await screen.findByRole("heading", { level: 1 });

    // Each register's text appears twice — once in a hidden measuring copy and
    // once in the visible one — so anchor on the visible copy. Selected by tag
    // as well as class: the dataset card is also a .glamli-home-panel, and only
    // the register copy is a <p>.
    const cell = (
      document.querySelector("p.glamli-home-panel") as HTMLElement
    ).parentElement as HTMLElement;
    const animated = () =>
      ([...cell.children] as HTMLElement[]).filter((p) =>
        p.classList.contains("glamli-home-panel"),
      );

    // The measuring copies hold the block's height and must stay still.
    expect(animated()).toHaveLength(1);
    expect(animated()[0].getAttribute("aria-hidden")).toBeNull();
    expect(animated()[0].textContent).toMatch(/always guessing/);

    await user.click(screen.getByRole("button", { name: "Expert" }));

    expect(animated()).toHaveLength(1);
    expect(animated()[0].textContent).toMatch(/ZeroR/);
  });

  it("staggers the dataset preview card's contents", async () => {
    renderWithProviders(<HomePage />);
    await screen.findByRole("heading", { level: 1 });

    const panel = screen
      .getByRole("heading", { name: "Bank Marketing" })
      .closest(".glamli-home-panel") as HTMLElement;
    expect(panel).not.toBeNull();

    // Title block, meta chips, column table, closing note — direct children, so
    // the :nth-of-type ladder in homeMotion.css addresses them in order.
    const items = [...panel.children].filter((el) =>
      el.classList.contains("glamli-home-item"),
    );
    expect(items).toHaveLength(4);
    // All one tag: :nth-of-type counts per tag name, so a mixed set would
    // restart the ladder and land several items on the same beat.
    expect(new Set(items.map((el) => el.tagName))).toEqual(new Set(["DIV"]));
  });

  it("swaps the preview when another task is picked", async () => {
    const user = userEvent.setup();
    renderWithProviders(<HomePage />);
    await screen.findByRole("heading", { level: 1 });

    // Classification is selected on arrival.
    expect(screen.getByRole("heading", { name: "Bank Marketing" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /what types of customers are there/i }));

    expect(screen.getByRole("heading", { name: "Wholesale Customers" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Bank Marketing" })).not.toBeInTheDocument();
  });

  it("marks the target column on a supervised dataset and omits it on a clustering one", async () => {
    const user = userEvent.setup();
    renderWithProviders(<HomePage />);
    await screen.findByRole("heading", { level: 1 });

    expect(screen.getByText("target")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /what types of customers are there/i }));

    // Clustering has no label to predict, so nothing should claim to be one.
    expect(screen.queryByText("target")).not.toBeInTheDocument();
    expect(screen.getByText(/no target column/i)).toBeInTheDocument();
  });

  it("describes each architecture figure for screen readers", async () => {
    renderWithProviders(<HomePage />);
    await screen.findByRole("heading", { level: 1 });

    // Scoped to the figures inside the enlarge buttons: the hero's walkthrough
    // poster is also an <img>, and it is covered by its own test below.
    const figures = screen
      .getAllByRole("button", { name: /enlarge figure/i })
      .map((button) => within(button).getByRole("img"));
    expect(figures).toHaveLength(3);
    expect(figures.map((img) => img.getAttribute("alt"))).toEqual([
      "GLAMLI agent tool-governance architecture",
      "GLAMLI deployed topology on Azure",
      "GLAMLI five-stage participant journey",
    ]);
  });

  it("offers the same door from the nav and the footer", async () => {
    renderWithProviders(<HomePage />);
    await screen.findByRole("heading", { level: 1 });

    const navigation = screen.getByRole("navigation");
    expect(within(navigation).getByRole("link", { name: /launch demo/i })).toHaveAttribute(
      "href",
      "/welcome",
    );

    const footer = screen.getByRole("contentinfo");
    expect(within(footer).getByRole("link", { name: /launch demo/i })).toHaveAttribute(
      "href",
      "/welcome",
    );
  });
});

/**
 * The figures carry 7px labels, so being able to open one full-screen is the
 * difference between a decorative diagram and a readable one.
 */
describe("HomePage architecture figure lightbox", () => {
  /** Renders the page and returns the three enlarge buttons, in document order. */
  async function renderPage() {
    renderWithProviders(<HomePage />);
    await screen.findByRole("heading", { level: 1 });
    return screen.getAllByRole("button", { name: /enlarge figure/i });
  }

  it("offers an enlarge control on every figure", async () => {
    const buttons = await renderPage();

    expect(buttons).toHaveLength(3);
    expect(buttons.map((b) => b.getAttribute("aria-label"))).toEqual([
      "Enlarge figure: How the AI's tool access is restricted",
      "Enlarge figure: How it runs in production, affordably",
      "Enlarge figure: What happens across a user's session",
    ]);
  });

  it("opens the chosen figure in a labelled dialog", async () => {
    const user = userEvent.setup();
    const buttons = await renderPage();

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();

    await user.click(buttons[1]);

    const dialog = screen.getByRole("dialog");
    expect(dialog).toHaveAccessibleName("How it runs in production, affordably");
    // The same diagram, not a placeholder — and still described for screen readers.
    expect(within(dialog).getByRole("img")).toHaveAttribute(
      "alt",
      "GLAMLI deployed topology on Azure",
    );
  });

  it("closes on Escape", async () => {
    const user = userEvent.setup();
    const buttons = await renderPage();
    await user.click(buttons[0]);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await user.keyboard("{Escape}");

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("closes on the close button", async () => {
    const user = userEvent.setup();
    const buttons = await renderPage();
    await user.click(buttons[0]);

    await user.click(screen.getByRole("button", { name: /close/i }));

    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("closes on the backdrop but not on the dialog itself", async () => {
    const user = userEvent.setup();
    const buttons = await renderPage();
    await user.click(buttons[0]);

    const dialog = screen.getByRole("dialog");
    await user.click(dialog);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    // The backdrop is the dialog's parent; clicking it dismisses.
    await user.click(dialog.parentElement as HTMLElement);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });

  it("takes focus on open and hands it back on close", async () => {
    const user = userEvent.setup();
    const buttons = await renderPage();

    await user.click(buttons[2]);
    expect(screen.getByRole("button", { name: /close/i })).toHaveFocus();

    await user.keyboard("{Escape}");
    // Back to the button that opened it, not the top of the document.
    expect(buttons[2]).toHaveFocus();
  });

  /**
   * jsdom computes no layout, so this cannot assert rendered sizes — it pins the
   * two declarations that make the image scale correctly, both of which were
   * wrong in a first pass. A definite panel height is what a percentage height
   * on the image resolves against; without it the image overflowed and pushed
   * the header bar off screen. And the image must fill its box rather than sit
   * at `auto`, which stops at the SVG's own width="1000" attribute — smaller
   * than the space the overlay exists to provide.
   */
  it("sizes the panel and image so the figure scales to the viewport", async () => {
    const user = userEvent.setup();
    const buttons = await renderPage();
    await user.click(buttons[0]);

    const dialog = screen.getByRole("dialog");
    expect(dialog.style.height).toBe("100%");
    expect(dialog.style.maxWidth).toBe("min(1400px, 96vw)");

    const img = within(dialog).getByRole("img");
    expect(img.style.width).toBe("100%");
    expect(img.style.height).toBe("100%");
    expect(img.style.objectFit).toBe("contain"); // keeps the 1000×660 aspect
  });

  it("freezes the page behind the overlay and restores it after", async () => {
    const user = userEvent.setup();
    const buttons = await renderPage();
    // The page scrolls inside the DS scope, not on <body>.
    const scope = document.querySelector<HTMLElement>(".glamli-ds") as HTMLElement;
    const before = scope.style.overflow;

    await user.click(buttons[0]);
    expect(scope.style.overflow).toBe("hidden");

    await user.keyboard("{Escape}");
    expect(scope.style.overflow).toBe(before);
  });
});

/**
 * The walkthrough screencast is not distributed with the open-source repo, so
 * the hero keeps only its still poster. The overlay behaviours that used to be
 * covered here (focus handling, scroll lock, backdrop dismissal) still live in
 * FigureLightbox and are exercised by the architecture-figure tests above.
 */
describe("HomePage walkthrough poster", () => {
  it("shows the still preview and never mounts a video", async () => {
    renderWithProviders(<HomePage />);
    await screen.findByRole("heading", { level: 1 });

    expect(
      screen.getByRole("img", { name: /reviewing a prepared experiment/i }),
    ).toBeInTheDocument();
    expect(document.querySelector("video")).toBeNull();
    expect(
      screen.queryByRole("button", { name: /play the glamli walkthrough/i }),
    ).not.toBeInTheDocument();
  });
});
