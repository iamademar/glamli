/**
 * Point-and-ask behaviour: while armed, a click in the main panel seeds a question and
 * must NOT activate the thing clicked (most askable elements are buttons with their own
 * handlers — a stat tile opens a modal).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

import { useUiStore } from "@/store/uiStore";

import { useAskMode } from "../useAskMode";

function wrapper({ children }: { children: React.ReactNode }) {
  return <MemoryRouter initialEntries={["/projects/p1/upload"]}>{children}</MemoryRouter>;
}

/** The main panel with a stat tile that has its own click handler. */
function mountPanel(): { tile: HTMLElement; tileClicks: () => number } {
  const main = document.createElement("main");
  main.className = "panel";
  main.innerHTML = `
    <button class="xp-tile">
      <div class="xp-tile-big">0 missing</div>
      <div class="xp-tile-small">across 0 columns</div>
    </button>
  `;
  document.body.appendChild(main);
  const tile = main.querySelector<HTMLElement>(".xp-tile")!;
  let clicks = 0;
  tile.addEventListener("click", () => {
    clicks += 1;
  });
  return { tile, tileClicks: () => clicks };
}

function clickInner(): void {
  document
    .querySelector(".xp-tile-big")!
    .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
}

beforeEach(() => {
  useUiStore.setState({ askMode: false, composerDraft: "", composerSeed: null });
});

afterEach(() => {
  document.body.innerHTML = "";
});

describe("useAskMode", () => {
  it("seeds a question and suppresses the element's own handler", () => {
    const { tileClicks } = mountPanel();
    useUiStore.setState({ askMode: true });
    renderHook(() => useAskMode(), { wrapper });

    clickInner();

    // The question is about the WHOLE tile, not just the clicked child.
    expect(useUiStore.getState().composerDraft).toBe(
      'What does "0 missing across 0 columns" mean? (I clicked this on the Upload screen.)',
    );
    // The tile's own onClick (which would open its modal) never ran.
    expect(tileClicks()).toBe(0);
    // Asking exits the mode.
    expect(useUiStore.getState().askMode).toBe(false);
  });

  it("notifies the caller (for telemetry) with the generated question", () => {
    mountPanel();
    const onPicked = vi.fn();
    useUiStore.setState({ askMode: true });
    renderHook(() => useAskMode(onPicked), { wrapper });

    clickInner();

    expect(onPicked).toHaveBeenCalledTimes(1);
    expect(onPicked.mock.calls[0][0]).toContain("0 missing across 0 columns");
  });

  it("leaves clicks alone when ask-mode is off", () => {
    const { tileClicks } = mountPanel();
    renderHook(() => useAskMode(), { wrapper });

    clickInner();

    expect(useUiStore.getState().composerDraft).toBe("");
    // The element behaves normally.
    expect(tileClicks()).toBe(1);
  });

  /**
   * The /run hero's tile grid plus its disclosure toggle (features/run/RunResults.tsx).
   * Mounted inside a `.card` so the fallback-to-the-whole-card path is live: a refusal
   * here has to come from ASK_SKIP_ATTR, not from the absence of an ancestor to walk to.
   */
  function mountHero(): { clicks: () => number } {
    const main = document.createElement("main");
    main.className = "panel";
    main.innerHTML = `
      <section class="card rr-hero">
        <div class="rr-stat-tiles">
          <div class="rr-stat-tile">
            <div class="rr-stat-label">Accuracy</div>
            <div class="rr-stat-value">90.6%</div>
            <div class="rr-stat-note">on the hold-out rows</div>
          </div>
        </div>
        <div class="rr-stat-more">
          <button class="rr-stat-disclosure" data-no-ask>
            <span class="rr-stat-caret"></span>Less detail
          </button>
        </div>
      </section>
    `;
    document.body.appendChild(main);
    let clicks = 0;
    main.querySelector(".rr-stat-disclosure")!.addEventListener("click", () => {
      clicks += 1;
    });
    return { clicks: () => clicks };
  }

  it("asks about a single hero stat tile", () => {
    mountHero();
    const onPicked = vi.fn();
    useUiStore.setState({ askMode: true });
    renderHook(() => useAskMode(onPicked), { wrapper });

    document
      .querySelector(".rr-stat-value")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    expect(useUiStore.getState().composerDraft).toContain(
      '"Accuracy 90.6% on the hold-out rows"',
    );
    expect(useUiStore.getState().askMode).toBe(false);
    expect(onPicked).toHaveBeenCalledTimes(1);
  });

  it("lets the More/Less detail toggle do its own job instead of asking", () => {
    // Distinct from the raw-data refusal below: that one swallows nothing and the element
    // has no action, so only the draft/armed pair can be asserted. Here the button DOES
    // have an action, and the point of the opt-out is that it still runs.
    const { clicks } = mountHero();
    useUiStore.setState({ askMode: true });
    renderHook(() => useAskMode(), { wrapper });

    document
      .querySelector(".rr-stat-caret")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    expect(useUiStore.getState().composerDraft).toBe("");
    // Not disarmed — the user is still hunting for something to ask about.
    expect(useUiStore.getState().askMode).toBe(true);
    // Nothing was prevented, so the toggle expanded/collapsed as usual.
    expect(clicks()).toBe(1);
  });

  it("ignores clicks on raw-data tables and stays armed", () => {
    const main = document.createElement("main");
    main.className = "panel";
    main.innerHTML = `<table class="xp-prev-table"><tbody><tr><td class="cell">58</td></tr></tbody></table>`;
    document.body.appendChild(main);
    useUiStore.setState({ askMode: true });
    renderHook(() => useAskMode(), { wrapper });

    main
      .querySelector(".cell")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    expect(useUiStore.getState().composerDraft).toBe("");
    // A non-askable click shouldn't punish the user by silently disarming.
    expect(useUiStore.getState().askMode).toBe(true);
  });

  /** The Domain worked example's shape: a declaring frame around a raw-data table. */
  const DECLARED = "What is this example showing me, and how does it relate to my task?";
  function mountDeclaringFrame(declare = true): { frameClicks: () => number; main: HTMLElement } {
    const main = document.createElement("main");
    main.className = "panel";
    main.innerHTML = `
      <div class="dom-example" role="img" aria-label="Example. Once trained…"
           data-no-chat-context ${declare ? `data-ask-question="${DECLARED}"` : ""}>
        <div class="dom-example-head"><span class="dom-example-badge">Example</span></div>
        <table class="xp-prev-table"><tbody><tr><td class="cell">1204</td></tr></tbody></table>
      </div>
    `;
    document.body.appendChild(main);
    let clicks = 0;
    main.querySelector(".dom-example")!.addEventListener("click", () => {
      clicks += 1;
    });
    return { frameClicks: () => clicks, main };
  }

  // Regression: clicking the example while armed used to seed the composer via the
  // frame's own onClick while leaving ask-mode ON — the veil stayed up saying "click
  // anything on the page". Declaring the question makes it a normal pick, so disarming
  // is no longer something the element has to remember to do.
  it.each([".cell", ".dom-example-badge"])(
    "picks a declaring frame clicked at %s, seeds ITS question, and disarms",
    (selector) => {
      const { frameClicks, main } = mountDeclaringFrame();
      const onPicked = vi.fn();
      useUiStore.setState({ askMode: true });
      renderHook(() => useAskMode(onPicked), { wrapper });

      main
        .querySelector(selector)!
        .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

      // The declared question, verbatim — not a scrape of the frame.
      expect(useUiStore.getState().composerDraft).toBe(DECLARED);
      // PRIVACY: the sampled row is rendered inside the picked element, and must not travel.
      expect(useUiStore.getState().composerDraft).not.toContain("1204");
      expect(useUiStore.getState().composerDraft).not.toContain("Example");
      expect(useUiStore.getState().composerDraft).not.toContain("I clicked this");
      // THE BUG: the mode must end. Previously this stayed true and the veil stayed up.
      expect(useUiStore.getState().askMode).toBe(false);
      expect(onPicked).toHaveBeenCalledTimes(1);
      expect(onPicked.mock.calls[0][0]).toBe(DECLARED);
      // Consumed like any other pick, so a declaring element that also had its own
      // handler could never fire it as a side effect of asking.
      expect(frameClicks()).toBe(0);
    },
  );

  it("a blocked frame with no declared question still stays armed", () => {
    // The blocklist behaviour the test above no longer covers: without a declaration,
    // data-no-chat-context still refuses the click outright.
    const { main } = mountDeclaringFrame(false);
    useUiStore.setState({ askMode: true });
    renderHook(() => useAskMode(), { wrapper });

    main
      .querySelector(".cell")!
      .dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));

    expect(useUiStore.getState().composerDraft).toBe("");
    expect(useUiStore.getState().askMode).toBe(true);
  });

  it("exits on Escape", () => {
    mountPanel();
    useUiStore.setState({ askMode: true });
    renderHook(() => useAskMode(), { wrapper });

    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));

    expect(useUiStore.getState().askMode).toBe(false);
  });

  it("marks the panel while armed and cleans up when disarmed", () => {
    mountPanel();
    const panel = document.querySelector("main.panel")!;
    useUiStore.setState({ askMode: true });
    const { rerender } = renderHook(() => useAskMode(), { wrapper });
    expect(panel.classList.contains("ask-mode")).toBe(true);

    useUiStore.setState({ askMode: false });
    rerender();
    expect(panel.classList.contains("ask-mode")).toBe(false);
  });
});
