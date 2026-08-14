/**
 * Point-and-ask keeps its target list in TWO places that must agree:
 *
 *   ASK_TARGET_SELECTOR   (features/assistant/screenContext.ts) — what can be PICKED
 *   .ask-mode X:hover     (design-system/styles.css)            — what gets the OUTLINE
 *
 * A selector present in the first but missing from the second is invisible, not inert:
 * the click still resolves and still asks, so the user hovers a row, sees nothing
 * highlight, clicks anyway, and gets a question about some much larger ancestor. That
 * exact drift shipped twice — `.dom-summary-row` was added to the JS list alone, and
 * `.xp-ov-block` had never been styled at all — which is why this test exists.
 *
 * There is no way to share one list between TS and CSS here: no CSS-in-JS, no PostCSS,
 * no codegen (styles.css is a plain static import). So the stylesheet is READ FROM DISK
 * and parsed — a real read of the shipped file, so there is no second copy of the list to
 * itself go stale. Note `getComputedStyle().outline` is NOT an option: vite.config.ts
 * sets `test: { css: false }`, so styles.css never reaches JSDOM and such an assertion
 * would pass vacuously against an empty string.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { ASK_TARGET_SELECTOR } from "../screenContext";

const STYLES_PATH = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../design-system/styles.css",
);
const SCREEN_CONTEXT_REL = "src/features/assistant/screenContext.ts";
const STYLES_REL = "src/design-system/styles.css";

/**
 * Selectors that legitimately have an outline but no ASK_TARGET_SELECTOR entry.
 *
 * Both are picked through the `data-ask-question` opt-in, which pickAskTarget checks
 * BEFORE ASK_TARGET_SELECTOR — so they are askable without a structural entry, and still
 * need the outline like anything else:
 *
 *   `.dom-example`          the Domain worked example.
 *   `.predict-model-field`  the /predict "Predict with" picker. A structural entry would
 *                           be wrong here — it would have to key off `.xp-cfg-field`, the
 *                           app's shared select-field class, making every dropdown in
 *                           Explore and Domain scrape-pickable too.
 *   `.predict-conf-block`   the /predict result card's confidence figure + bar. A wrapper
 *                           that exists only to be pointed at, so a click asks about the
 *                           confidence instead of the entire result card.
 *   `.predict-result-value` that card's answer line, for the same reason — without it a
 *                           click on the headline answer scraped the confidence and the
 *                           evidence panels along with it.
 */
const OUTLINE_ONLY = [
  ".dom-example",
  ".predict-model-field",
  ".predict-conf-block",
  ".predict-result-value",
];

/** `[role='button']` in TS vs `[role="button"]` in CSS — same selector, different quotes. */
const normalise = (s: string) => s.trim().replace(/'/g, '"');

/** The selectors ASK_TARGET_SELECTOR is built from. */
function pickableSelectors(): string[] {
  return ASK_TARGET_SELECTOR.split(",").map(normalise).filter(Boolean);
}

/**
 * The selectors carrying the ask-mode hover outline.
 *
 * Comments are stripped before splitting: a `/* … *\/` block sitting between selectors
 * would otherwise survive into an entry and never match anything.
 */
function outlinedSelectors(): string[] {
  const css = readFileSync(STYLES_PATH, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  // The rule group is the one whose body sets the accent outline.
  const match = /((?:\s*\.ask-mode [^{}]+?:hover\s*,?)+)\s*\{\s*outline: 2px solid/.exec(css);
  if (!match) {
    throw new Error(
      `Could not find the ".ask-mode …:hover { outline: … }" rule group in ${STYLES_REL}. ` +
        `If it was renamed or reformatted, update this test's parser.`,
    );
  }
  return match[1]
    .split(",")
    .map((s) => normalise(s).replace(/^\.ask-mode\s+/, "").replace(/:hover$/, ""))
    .filter(Boolean);
}

describe("point-and-ask target parity (screenContext.ts ↔ styles.css)", () => {
  it("finds both lists", () => {
    // Guards the parser itself: if either extraction silently returned nothing, the
    // set comparisons below would pass vacuously.
    expect(pickableSelectors().length).toBeGreaterThan(10);
    expect(outlinedSelectors().length).toBeGreaterThan(10);
  });

  it("gives every pickable selector a hover outline", () => {
    const outlined = new Set(outlinedSelectors());
    const missing = pickableSelectors().filter((s) => !outlined.has(s));

    expect(
      missing,
      `These selectors can be PICKED by point-and-ask but have no hover outline, so they ` +
        `are askable while looking inert:\n  ${missing.join("\n  ")}\n` +
        `Add ".ask-mode <selector>:hover" to the SYNC rule group in ${STYLES_REL}, ` +
        `or drop the entry from ASK_TARGET_SELECTOR in ${SCREEN_CONTEXT_REL}.`,
    ).toEqual([]);
  });

  it("outlines nothing that cannot be picked, except the documented opt-ins", () => {
    // The reverse direction is a weaker rule but still worth pinning: an outline on
    // something pickAskTarget refuses would promise a question the click won't deliver.
    const pickable = new Set(pickableSelectors());
    const stray = outlinedSelectors().filter(
      (s) => !pickable.has(s) && !OUTLINE_ONLY.includes(s),
    );

    expect(
      stray,
      `These selectors outline on hover but cannot be picked, so the outline promises a ` +
        `question that clicking won't produce:\n  ${stray.join("\n  ")}\n` +
        `Either add them to ASK_TARGET_SELECTOR in ${SCREEN_CONTEXT_REL}, or — if they are ` +
        `picked some other way (see OUTLINE_ONLY in this file) — document them there.`,
    ).toEqual([]);
  });
});
