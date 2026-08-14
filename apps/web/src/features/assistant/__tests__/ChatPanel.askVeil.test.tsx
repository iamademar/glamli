/**
 * Ask-mode's two feedback affordances in the chat panel:
 *  - a veil over the assistant panel while armed (the mode only listens on main.panel, so
 *    clicking in the aside does nothing and the veil says so), and
 *  - a one-shot wiggle on the composer box when a question is seeded, since the user is
 *    looking out at the page when the text lands.
 *
 * The wiggle is deliberately scoped to point-and-ask picks, NOT to composerSeed — the
 * "Ask about this" pills in Setup/Run/Explore seed the same store field and must not
 * shake the box. That distinction is pinned below.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { useUiStore } from "@/store/uiStore";
import { renderWithProviders } from "@/test/renderWithProviders";

import { ChatPanel } from "../ChatPanel";

function renderPanel() {
  return renderWithProviders(<ChatPanel />, { route: "/projects/p1/upload" });
}

/** The main panel ask-mode listens on, with an askable tile (mirrors useAskMode.test). */
function mountMainPanel(): void {
  const main = document.createElement("main");
  main.className = "panel";
  main.innerHTML = `
    <button class="xp-tile">
      <div class="xp-tile-big">0 missing</div>
      <div class="xp-tile-small">across 0 columns</div>
    </button>
  `;
  document.body.appendChild(main);
}

function clickTile(): void {
  document
    .querySelector(".xp-tile-big")!
    .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

/**
 * The Domain worked example: a frame that DECLARES its question rather than being
 * scraped. It is the one ask target with no action of its own, so these tests pin that
 * picking it behaves like every other pick from the panel's point of view.
 */
const DECLARED = "What is this example showing me, and how does it relate to my task?";

function mountDeclaringFrame(): void {
  const main = document.createElement("main");
  main.className = "panel";
  main.innerHTML = `
    <div class="dom-example" role="img" data-no-chat-context data-ask-question="${DECLARED}">
      <div class="dom-example-head"><span class="dom-example-badge">Example</span></div>
      <table class="xp-prev-table"><tbody><tr><td class="cell">1204</td></tr></tbody></table>
    </div>
  `;
  document.body.appendChild(main);
}

function clickFrame(): void {
  document
    .querySelector(".dom-example-badge")!
    .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

const veil = () => document.querySelector(".ask-panel-veil");
const box = () => document.querySelector(".composer-box")!;

beforeEach(() => {
  useUiStore.setState({
    askMode: false,
    composerDraft: "",
    composerSeed: null,
    composerWiggleNonce: 0,
  });
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("ask-mode veil", () => {
  it("is absent until the mode is armed", () => {
    renderPanel();
    expect(veil()).toBeNull();
  });

  it("covers the panel while armed and clears when the mode ends", async () => {
    renderPanel();
    await userEvent.click(screen.getByRole("button", { name: /click and ask/i }));

    expect(veil()).not.toBeNull();
    expect(veil()!.textContent ?? "").toMatch(/click anything on the page/i);
    // Purely decorative: the toggle's aria-pressed carries the state, so the veil must
    // not add anything for assistive tech to land on.
    expect(veil()!.getAttribute("aria-hidden")).toBe("true");

    act(() => useUiStore.setState({ askMode: false }));
    expect(veil()).toBeNull();
  });

  it("leaves the toggle clickable so the veil can be dismissed without Escape", async () => {
    renderPanel();
    const toggle = screen.getByRole("button", { name: /click and ask/i });

    await userEvent.click(toggle);
    expect(useUiStore.getState().askMode).toBe(true);

    // Still reachable and still toggling while the veil is up.
    await userEvent.click(screen.getByRole("button", { name: /click and ask/i }));
    expect(useUiStore.getState().askMode).toBe(false);
    expect(veil()).toBeNull();
  });

  it("clears when a declaring frame is picked", async () => {
    // Regression, stated where the user sees it: picking the Domain worked example used
    // to seed the composer while leaving the veil up, because the frame answered the
    // click itself instead of going through point-and-ask.
    mountDeclaringFrame();
    renderPanel();
    await userEvent.click(screen.getByRole("button", { name: /click and ask/i }));
    expect(veil()).not.toBeNull();

    await act(async () => {
      clickFrame();
      await new Promise(requestAnimationFrame);
    });

    expect(useUiStore.getState().composerDraft).toBe(DECLARED);
    expect(veil()).toBeNull();
  });
});

describe("composer wiggle", () => {
  it("does not wiggle at rest", () => {
    renderPanel();
    expect(box().classList.contains("is-wiggling")).toBe(false);
  });

  it("wiggles when a point-and-ask click seeds a question", async () => {
    mountMainPanel();
    renderPanel();
    await userEvent.click(screen.getByRole("button", { name: /click and ask/i }));

    await act(async () => {
      clickTile();
      // The class is applied in a rAF so a repeat pick restarts the animation.
      await new Promise(requestAnimationFrame);
    });

    expect(useUiStore.getState().composerDraft).toContain("0 missing across 0 columns");
    expect(box().classList.contains("is-wiggling")).toBe(true);
  });

  it("does not wiggle when the composer is seeded by an Ask-about-this pill", async () => {
    renderPanel();

    await act(async () => {
      // The Setup/Run "Ask about this" pill path: straight to the store, no point-and-ask
      // click and no wiggle-nonce bump — must not shake the box.
      useUiStore.getState().seedComposer("Why is accuracy low?");
      await new Promise(requestAnimationFrame);
    });

    expect(useUiStore.getState().composerDraft).toBe("Why is accuracy low?");
    expect(box().classList.contains("is-wiggling")).toBe(false);
  });

  it("wiggles when composerWiggleNonce is bumped (Explore follow-up pill path)", async () => {
    renderPanel();

    // The Explore follow-up pill seeds AND asks for the nudge via the nonce. The bump lands
    // in its own act so the nonce effect (which schedules the wiggle's rAF) flushes before we
    // wait on the frame — the effect only runs after the act it was triggered in commits.
    act(() => {
      useUiStore.getState().seedComposer("What is age?");
      useUiStore.getState().bumpComposerWiggle();
    });
    await act(async () => {
      await new Promise(requestAnimationFrame);
    });

    expect(useUiStore.getState().composerDraft).toBe("What is age?");
    expect(box().classList.contains("is-wiggling")).toBe(true);
  });

  it("wiggles exactly once when a declaring frame is picked", async () => {
    // The Domain worked example used to seed AND bump the nonce itself, in parallel with
    // the pick path. Now it is only ever a pick, so the nonce must stay untouched — that
    // is what proves there is one path rather than two that happen to agree.
    mountDeclaringFrame();
    renderPanel();
    await userEvent.click(screen.getByRole("button", { name: /click and ask/i }));

    await act(async () => {
      clickFrame();
      await new Promise(requestAnimationFrame);
    });

    expect(useUiStore.getState().composerDraft).toBe(DECLARED);
    expect(box().classList.contains("is-wiggling")).toBe(true);
    expect(useUiStore.getState().composerWiggleNonce).toBe(0);
  });
});
