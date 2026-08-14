/**
 * Capture what the participant currently sees in the main panel, so a deictic chat
 * question ("why is 0 missing?", "what does this mean?") can be resolved against the
 * screen instead of answered blind.
 *
 * Deliberately a plain text scrape of the rendered DOM rather than per-view structured
 * summaries: it covers every stage the moment it ships and can never drift out of sync
 * with the views, at the cost of some noise.
 *
 * PRIVACY — the one thing this module must not get wrong. The assistant's context is
 * otherwise "schema + verified summary + class distribution, never raw rows" (master
 * §16). Several views render RAW participant values on screen, so those subtrees are
 * stripped before the text is read (see RAW_DATA_SELECTORS). That makes the guarantee a
 * *maintained blocklist* rather than a structural one: a new view that renders raw
 * values must be added here, or marked `data-no-chat-context`.
 */

/**
 * Selectors whose subtrees render RAW participant data and must never reach the model.
 *
 * Verified against the codebase — note raw rows appear in FOUR places across THREE
 * stages, not just the Explore Inspect tab:
 *   .xp-prev-table  → Explore Inspect (DataPreviewTab) AND Domain (PredictPreview)
 *   table.preview   → Upload (FileCard) AND Upload (UploadStage)
 *
 * Derived-statistic tables (.xp-tech-table, .xp-heat, .mc-confusion-table) are NOT
 * listed: they carry no raw rows and are useful context.
 *
 * `[data-no-chat-context]` is the escape hatch for future raw-value views — cheaper to
 * mark the component than to edit this list.
 *
 * Orthogonal to `[data-ask-question]` below, and the two routinely co-occur on the same
 * node: this list governs what may be READ off the screen, that attribute supplies a
 * string the component computed instead. A view can be off-limits to the scrape and
 * still be askable.
 */
export const RAW_DATA_SELECTORS = [
  ".xp-prev-table",
  "table.preview",
  "[data-no-chat-context]",
];

/** Non-content nodes that would only add noise. */
const NOISE_SELECTORS = ["script", "style", "svg", "noscript", '[aria-hidden="true"]'];

/** Cap so a long page can't blow the prompt. Truncation is marked so the model knows. */
export const MAX_SCREEN_CONTEXT_CHARS = 4000;

const TRUNCATION_MARKER = "… (truncated)";

/**
 * How both screen-reading features locate the main panel — see AppShell's `<main>`.
 *
 * A CONTRACT, not a style hook: `.panel` is a legacy class, and the DS migration
 * removed it from the shell precisely because it carries the old cream palette. That
 * silently broke point-and-ask AND screen capture at once, because both find their root
 * by this selector and both fail closed (no listener / empty context) rather than
 * erroring. Named here so the shell, useAskMode and captureScreenContext share one
 * definition instead of three copies of a string literal.
 *
 * AppShell.askContract.test.tsx asserts the real shell still matches it.
 */
export const MAIN_PANEL_SELECTOR = "main.panel";

/** The main panel — see AppShell (`<main className="panel">`). */
function defaultRoot(): HTMLElement | null {
  if (typeof document === "undefined") return null;
  return document.querySelector<HTMLElement>(MAIN_PANEL_SELECTOR);
}

/**
 * Readable text for an element, with a space at every element boundary.
 *
 * `textContent` concatenates child text nodes with NOTHING between them — it has no
 * notion of layout — so adjacent block siblings glue together:
 *   `<span>pdays</span><span>8,257</span>` → "pdays8,257"
 *   `<div>28,029 outliers</div><div>in 6 columns</div>` → "28,029 outliersin 6 columns"
 * Both render with visual separation, so the run-together text reads as a typo to the
 * participant and misleads the model. Walking the tree and joining on element
 * boundaries restores the separation; runs of whitespace are then collapsed, so text
 * that already had spaces is unaffected.
 */
function elementText(el: Element): string {
  const parts: string[] = [];
  const walk = (node: Node): void => {
    if (node.nodeType === Node.TEXT_NODE) {
      parts.push(node.nodeValue ?? "");
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    // A boundary on each side of an element keeps siblings apart without inventing
    // spaces inside a single run of text.
    parts.push(" ");
    node.childNodes.forEach(walk);
    parts.push(" ");
  };
  el.childNodes.forEach(walk);
  return parts.join("").replace(/\s+/g, " ").trim();
}

/**
 * The visible text of `root` (default: the main panel), with raw-data subtrees removed,
 * whitespace collapsed, and the result capped.
 *
 * Returns "" when there is nothing to capture, so the caller can omit the field rather
 * than send an empty string.
 */
export function captureScreenContext(root?: HTMLElement | null): string {
  const el = root === undefined ? defaultRoot() : root;
  if (!el) return "";

  // Clone first: stripping must never mutate the live DOM the user is looking at.
  const clone = el.cloneNode(true) as HTMLElement;
  for (const selector of [...RAW_DATA_SELECTORS, ...NOISE_SELECTORS]) {
    clone.querySelectorAll(selector).forEach((node) => node.remove());
  }

  const text = elementText(clone);
  if (!text) return "";
  if (text.length <= MAX_SCREEN_CONTEXT_CHARS) return text;
  return text.slice(0, MAX_SCREEN_CONTEXT_CHARS).trimEnd() + TRUNCATION_MARKER;
}

// --- point-and-ask -----------------------------------------------------------
//
// Clicking a nested node must resolve to the nearest *meaningful* block, not the
// deepest element: a stat tile renders "0 missing" and "across 0 columns" as separate
// children, so grabbing only the clicked node loses the context that makes the question
// worth asking.

/**
 * Opt-OUT for a control that is UI chrome rather than content: a disclosure toggle, a
 * pagination arrow — something whose rendered text ("Less detail") answers no question
 * worth asking.
 *
 * Why an attribute and not just "leave it out of ASK_TARGET_SELECTOR": omitting a block
 * doesn't drop the click, it hands it to the nearest coarser ancestor (see the
 * ASK_TARGET_SELECTOR docblock). The first user is the /run hero's stat disclosure, which
 * sits inside `section.card.rr-hero` — without this the click would resolve to the entire
 * hero card, and would be saved from asking about it only by MAX_ASK_TEXT_CHARS happening
 * to overflow. This attribute makes the refusal intentional instead of incidental.
 *
 * Applies to the marked element AND its subtree (the toggle's caret `<span>` is a click
 * target in its own right), so it is matched with `closest` from the clicked node.
 *
 * NOT a privacy control, and deliberately distinct from `data-no-chat-context`: this says
 * "not worth a question", not "must never reach the model". Marked text is still READ by
 * captureScreenContext — the assistant may legitimately need to know that the extra hero
 * tiles are currently collapsed. Use `data-no-chat-context` when the subtree renders raw
 * participant values.
 *
 * Declared ABOVE ASK_TARGET_SELECTOR because that list interpolates it.
 */
export const ASK_SKIP_ATTR = "data-no-ask";

/**
 * Containers that read as one "thing" a participant would point at. Listed conceptually
 * from most specific (a tile, a chip) to least (a section), but that ordering is
 * DOCUMENTATION ONLY: these are joined into one selector and `closest` walks the DOM
 * outward from the click, stopping at the first ancestor matching ANY of them. Depth
 * decides the winner, never position in this array.
 *
 * The practical consequence, and the trap: a block missing from this list doesn't become
 * unaskable — the walk continues past it to whatever coarse ancestor matches next, so a
 * click on a small row can quietly ask about a whole card. `.dom-summary-row` is here for
 * exactly that reason (the Domain "Current setup" rail and Setup's plan rail render their
 * label/value pairs as plain divs, which otherwise resolved to the entire rail `section`).
 * Any new component that reads as its own "thing" needs an entry.
 *
 * The same trap runs in reverse for anything you want to make UNaskable: removing an entry
 * (or never adding one) hands the click to a coarser ancestor rather than dropping it. Use
 * :data:`ASK_SKIP_ATTR` for that — it is the only thing that actually stops the walk.
 *
 * SYNC — every entry here must also have an `.ask-mode X:hover` outline rule in
 * design-system/styles.css (search "SYNC" there), or the element is pickable but never
 * highlights and the affordance lies about what is live. askTargetParity.test.ts enforces
 * it. Entries are also expected to be REACHABLE: point-and-ask listens only on
 * `main.panel`, so anything rendered in the chat aside can never be picked, and a
 * selector matching nothing in the app is dead weight that the parity test would force
 * a pointless CSS rule for.
 */
export const ASK_TARGET_SELECTOR = [
  // The :not() is belt-and-braces — pickAskTarget already refuses ASK_SKIP_ATTR before it
  // reaches this list. It is written here so the selector stays a truthful description of
  // what is pickable, and so it matches the stylesheet's rule verbatim (parity test).
  `button:not([${ASK_SKIP_ATTR}])`,
  "[role='button']",
  ".xp-tile",
  ".xp-col-tile",
  ".rr-stat-tile",
  ".dom-chip",
  ".xp-pill",
  ".dom-summary-row",
  "th",
  "td",
  "li",
  "tr",
  "h1",
  "h2",
  "h3",
  "p",
  ".card",
  ".xp-ov-block",
  "section",
].join(", ");

/** Longest quoted snippet a generated question will carry. */
export const MAX_ASK_TEXT_CHARS = 300;

/**
 * Opt-in for a view that wants point-and-ask to use ITS question instead of a scrape.
 *
 * Why this exists: the default question quotes the clicked element's rendered text, which
 * is the wrong thing to say about some blocks and an unsafe thing to say about any block
 * that renders participant values. A component that already knows what its picture means
 * can put that sentence here and get picked normally.
 *
 * PRIVACY — this is why declaring is checked BEFORE :data:`RAW_DATA_SELECTORS`, which
 * looks like a hole and is not. That blocklist exists to constrain SCRAPED TEXT: its
 * entire risk model is "elementText() walks a subtree that renders participant values".
 * A declared question bypasses `elementText` altogether — neither function below reads a
 * single character out of the subtree — so a declaration REPLACES the scrape rather than
 * escaping the blocklist. What the model receives is a string the component computed.
 *
 * The contract that comes with it: the declaring component owns the privacy of the string
 * it supplies, and must compose it from SCHEMA (task type, column names) and never from
 * values. Both users so far pair it with `data-no-chat-context` for the same reason —
 * that keeps the scrape out while this lets the pick in:
 *
 *   `exampleQuestion`  features/domain/PredictPreview.tsx — the worked example's frame,
 *                      which draws a real sampled row.
 *   `sheetQuestion`    features/predict/PredictSheet.tsx — the Predict form, whose
 *                      dropdowns, seeded defaults and hint strip all render real values.
 */
export const ASK_QUESTION_ATTR = "data-ask-question";

/**
 * Cap for a declared question. Deliberately far above MAX_ASK_TEXT_CHARS: that one bounds
 * text of unknown provenance, while a declaration is authored copy and the real risk is
 * only a runaway string. The Domain example's longest realistic question is ~290 chars
 * (a 64-character column name interpolated twice), which would sit uncomfortably against
 * a 300 cap and silently make the frame unaskable.
 */
export const MAX_DECLARED_ASK_CHARS = 600;

/** The usable declared question on an element, or null when it hasn't declared one. */
function declaredQuestion(el: Element | null): string | null {
  const raw = el?.getAttribute(ASK_QUESTION_ATTR)?.trim();
  if (!raw) return null;
  // Over-length declarations fall through to the normal path rather than truncating: half
  // a sentence in the composer is worse than the element simply not being askable.
  if (raw.length > MAX_DECLARED_ASK_CHARS) return null;
  return raw;
}

/**
 * The element a point-and-ask click should be about, or `null` when the click isn't
 * askable.
 *
 * An element that declares its own question wins outright — see :data:`ASK_QUESTION_ATTR`
 * for why that ordering is safe. Otherwise: `null` for anything marked
 * :data:`ASK_SKIP_ATTR`, for anything inside a raw-data subtree — the same
 * :data:`RAW_DATA_SELECTORS` the screen-context scrape strips, so the two features can
 * never disagree about what is off-limits — and for targets with no text or far too much
 * of it (clicking a whole section shouldn't paste the page into the composer).
 */
export function pickAskTarget(node: Element | null): HTMLElement | null {
  if (!node) return null;
  // A declared question needs no ASK_TARGET_SELECTOR match: the attribute IS the opt-in,
  // so a view can make any block askable without also giving it a structural class.
  const declaring = node.closest<HTMLElement>(`[${ASK_QUESTION_ATTR}]`);
  if (declaring && declaredQuestion(declaring)) return declaring;
  // Chrome: refuse before the walk, so an opted-out control can't resolve to its container.
  if (node.closest(`[${ASK_SKIP_ATTR}]`)) return null;
  // Privacy: never let a click reach raw participant values.
  for (const selector of RAW_DATA_SELECTORS) {
    if (node.closest(selector)) return null;
  }
  const target = node.closest<HTMLElement>(ASK_TARGET_SELECTOR);
  if (!target) return null;
  const text = elementText(target);
  if (!text || text.length > MAX_ASK_TEXT_CHARS) return null;
  return target;
}

/**
 * The question seeded into the composer for a clicked element. ``where`` (the stage
 * label) is appended so the assistant can disambiguate a value that appears more than
 * once; the accompanying screen-context turn supplies the rest of the page.
 *
 * A declared question is returned verbatim, with no quoting and no locator: it is already
 * a whole sentence written for this screen, so wrapping it in `What does "…" mean?` or
 * appending "I clicked this on the Domain screen" would only read as a duplicate.
 */
export function askQuestionFor(el: HTMLElement, where?: string | null): string {
  const declared = declaredQuestion(el);
  if (declared) return declared;
  const text = elementText(el);
  const locator = where ? ` (I clicked this on the ${where} screen.)` : "";
  return `What does "${text}" mean?${locator}`;
}
