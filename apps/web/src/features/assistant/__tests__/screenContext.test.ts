/**
 * Screen-context capture — what the chat sends about the visible main panel.
 *
 * The privacy assertions here are the important ones: raw participant values rendered
 * on screen (preview tables) must never reach the model, so those subtrees are stripped
 * before the text is read.
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  askQuestionFor,
  captureScreenContext,
  MAX_ASK_TEXT_CHARS,
  MAX_DECLARED_ASK_CHARS,
  MAX_SCREEN_CONTEXT_CHARS,
  pickAskTarget,
} from "../screenContext";

function mount(html: string): HTMLElement {
  const main = document.createElement("main");
  main.className = "panel";
  main.innerHTML = html;
  document.body.appendChild(main);
  return main;
}

afterEach(() => {
  document.body.innerHTML = "";
});

describe("captureScreenContext", () => {
  it("captures the visible text of the main panel", () => {
    mount(`
      <h1>Let's look at <code>bank-full.csv</code>.</h1>
      <div class="xp-tile"><div class="big">0 missing</div><div class="small">across 0 columns</div></div>
    `);
    const text = captureScreenContext();
    expect(text).toContain("bank-full.csv");
    expect(text).toContain("0 missing");
    expect(text).toContain("across 0 columns");
  });

  it("collapses whitespace into a single-line summary", () => {
    mount(`<div>  45,211
      rows   </div>`);
    expect(captureScreenContext()).toBe("45,211 rows");
  });

  // --- privacy: raw participant values must never be captured -------------------

  it("strips the Explore/Domain preview table (raw participant rows)", () => {
    mount(`
      <h2>Data preview</h2>
      <table class="xp-prev-table">
        <tbody><tr><td>58</td><td>management</td><td>married</td></tr></tbody>
      </table>
    `);
    const text = captureScreenContext();
    expect(text).toContain("Data preview");
    // The heading survives; the row values do not.
    expect(text).not.toContain("management");
    expect(text).not.toContain("married");
    expect(text).not.toContain("58");
  });

  it("strips the Upload preview table (raw participant rows)", () => {
    mount(`
      <h2>File preview</h2>
      <table class="preview">
        <tbody><tr><td>secret-value</td></tr></tbody>
      </table>
    `);
    const text = captureScreenContext();
    expect(text).toContain("File preview");
    expect(text).not.toContain("secret-value");
  });

  it("strips anything marked data-no-chat-context", () => {
    mount(`
      <div>Keep this</div>
      <div data-no-chat-context><span>hide this</span></div>
    `);
    const text = captureScreenContext();
    expect(text).toContain("Keep this");
    expect(text).not.toContain("hide this");
  });

  it("keeps derived-statistic tables (no raw rows in them)", () => {
    mount(`
      <table class="xp-tech-table"><tbody><tr><td>age</td><td>numeric</td></tr></tbody></table>
    `);
    const text = captureScreenContext();
    expect(text).toContain("age");
    expect(text).toContain("numeric");
  });

  it("does not mutate the live DOM while stripping", () => {
    const main = mount(`
      <table class="xp-prev-table"><tbody><tr><td>58</td></tr></tbody></table>
    `);
    captureScreenContext();
    // The user is still looking at this table — capture must work on a clone.
    expect(main.querySelector(".xp-prev-table")).not.toBeNull();
    expect(main.textContent).toContain("58");
  });

  // --- noise + bounds -----------------------------------------------------------

  it("skips script, style and aria-hidden noise", () => {
    mount(`
      <div>Real content</div>
      <script>const secret = 1;</script>
      <style>.a { color: red }</style>
      <div aria-hidden="true">decorative</div>
    `);
    const text = captureScreenContext();
    expect(text).toContain("Real content");
    expect(text).not.toContain("secret");
    expect(text).not.toContain("color: red");
    expect(text).not.toContain("decorative");
  });

  it("caps long pages and marks the truncation", () => {
    mount(`<div>${"lorem ipsum ".repeat(2000)}</div>`);
    const text = captureScreenContext();
    expect(text.length).toBeGreaterThan(MAX_SCREEN_CONTEXT_CHARS);
    expect(text.length).toBeLessThanOrEqual(MAX_SCREEN_CONTEXT_CHARS + 20);
    expect(text).toContain("(truncated)");
  });

  it("returns empty string when there is no main panel", () => {
    expect(captureScreenContext()).toBe("");
  });

  it("returns empty string for an empty panel", () => {
    mount("   ");
    expect(captureScreenContext()).toBe("");
  });

  it("accepts an explicit root", () => {
    const el = document.createElement("div");
    el.innerHTML = "<span>scoped</span>";
    expect(captureScreenContext(el)).toBe("scoped");
  });
});

describe("pickAskTarget", () => {
  it("walks up from nested text to the whole tile", () => {
    // A stat tile splits its text across children — clicking the big number alone
    // would lose "across 0 columns", which is the context worth asking about.
    mount(`
      <button class="xp-tile xp-tile-ok">
        <div class="xp-tile-big">0 missing</div>
        <div class="xp-tile-small">across 0 columns</div>
      </button>
    `);
    const big = document.querySelector(".xp-tile-big")!;
    const target = pickAskTarget(big);
    expect(target).not.toBeNull();
    expect(target!.classList.contains("xp-tile")).toBe(true);
    expect(askQuestionFor(target!)).toBe('What does "0 missing across 0 columns" mean?');
  });

  it("returns null inside the Explore/Domain preview table (privacy)", () => {
    mount(`
      <table class="xp-prev-table">
        <tbody><tr><td class="cell">management</td></tr></tbody>
      </table>
    `);
    expect(pickAskTarget(document.querySelector(".cell"))).toBeNull();
  });

  it("returns null inside the Upload preview table (privacy)", () => {
    mount(`
      <table class="preview"><tbody><tr><td class="cell">secret-value</td></tr></tbody></table>
    `);
    expect(pickAskTarget(document.querySelector(".cell"))).toBeNull();
  });

  it("returns null for empty targets", () => {
    mount(`<p class="empty">   </p>`);
    expect(pickAskTarget(document.querySelector(".empty"))).toBeNull();
  });

  it("returns null for absurdly long targets", () => {
    mount(`<section class="huge">${"word ".repeat(200)}</section>`);
    expect(pickAskTarget(document.querySelector(".huge"))).toBeNull();
  });

  it("returns null when nothing meaningful is above the node", () => {
    expect(pickAskTarget(null)).toBeNull();
  });

  it("picks the innermost meaningful block when blocks nest", () => {
    mount(`
      <section>
        <div class="card"><h3 class="heading">Model leaderboard</h3></div>
      </section>
    `);
    const target = pickAskTarget(document.querySelector(".heading"));
    expect(target!.tagName).toBe("H3");
  });
});

describe("askQuestionFor", () => {
  it("quotes the text and appends a stage locator", () => {
    const el = document.createElement("p");
    el.textContent = "0 outliers";
    expect(askQuestionFor(el, "Upload")).toBe(
      'What does "0 outliers" mean? (I clicked this on the Upload screen.)',
    );
  });

  it("omits the locator when no stage is given", () => {
    const el = document.createElement("p");
    el.textContent = "0 outliers";
    expect(askQuestionFor(el)).toBe('What does "0 outliers" mean?');
  });

  it("collapses whitespace in the quoted text", () => {
    const el = document.createElement("div");
    el.innerHTML = "<span>0 missing</span>\n   <span>across 0 columns</span>";
    expect(askQuestionFor(el)).toBe('What does "0 missing across 0 columns" mean?');
  });

  it("only ever quotes text within the ask cap", () => {
    // pickAskTarget rejects anything longer, so the question can't blow the composer.
    mount(`<p class="long">${"x".repeat(MAX_ASK_TEXT_CHARS + 50)}</p>`);
    expect(pickAskTarget(document.querySelector(".long"))).toBeNull();
  });

  // --- element boundaries must not glue words together (regression) --------------
  // textContent concatenates siblings with nothing between them, which produced
  // "pdays8,257 (18%)" and "⚠28,029 outliersin 6 numeric columns".

  it("separates adjacent sibling elements instead of gluing their text", () => {
    mount(`
      <button class="xp-rank-row">
        <span class="xp-rank-name mono">pdays</span><span class="xp-rank-val">8,257 (18%)</span>
      </button>
    `);
    const target = pickAskTarget(document.querySelector(".xp-rank-name"))!;
    expect(askQuestionFor(target)).toBe('What does "pdays 8,257 (18%)" mean?');
  });

  it("separates an icon span from the text that follows it", () => {
    mount(`
      <button class="xp-tile xp-tile-warn"><span class="xp-tile-icon">⚠</span><div class="xp-tile-big">28,029 outliers</div><div class="xp-tile-small">in 6 numeric columns · 3.6% of cells</div></button>
    `);
    const target = pickAskTarget(document.querySelector(".xp-tile-big"))!;
    expect(askQuestionFor(target)).toBe(
      'What does "⚠ 28,029 outliers in 6 numeric columns · 3.6% of cells" mean?',
    );
  });

  it("does not insert spaces inside a single run of text", () => {
    mount(`<p class="plain">A quick look at each column.</p>`);
    const target = pickAskTarget(document.querySelector(".plain"))!;
    expect(askQuestionFor(target)).toBe('What does "A quick look at each column." mean?');
  });

  it("keeps inline formatting readable without doubling spaces", () => {
    mount(`<p class="rich">The target column is <code>y</code> here.</p>`);
    const target = pickAskTarget(document.querySelector(".rich"))!;
    expect(askQuestionFor(target)).toBe('What does "The target column is y here." mean?');
  });
});

describe("pickAskTarget — summary-rail rows", () => {
  /**
   * The shared rail shell (Domain's "Current setup", Setup's plan rail): a section whose
   * scroll body holds an eyebrow, a heading and a stack of label/value rows, with the two
   * advance buttons pinned below. Mirrors ReviewSidebar + SummaryRail.
   */
  function mountRail(): void {
    mount(`
      <section class="setup-plan dom-rail-card">
        <div class="setup-plan-scroll">
          <div class="dom-summary-eyebrow">Current setup</div>
          <h2 class="dom-summary-title">Using the columns to learn from, the model will guess whether y is yes or no.</h2>
          <div class="dom-summary-row"><span>What you're doing</span><span class="val">Guess the value</span></div>
          <div class="dom-summary-row"><span>The column to predict</span><span class="val mono">y</span></div>
          <div class="dom-summary-row"><span>Columns to learn from</span><span class="val">16 selected</span></div>
        </div>
        <div class="setup-plan-actions">
          <div class="setup-plan-buttons">
            <button class="btn btn-primary">Continue</button>
            <button class="btn">✦ Ask about this setup</button>
          </div>
        </div>
      </section>
    `);
  }

  const rows = () => Array.from(document.querySelectorAll(".dom-summary-row"));

  it("resolves a click on the VALUE to its own row, not the whole rail", () => {
    // Regression: .dom-summary-row matched nothing in ASK_TARGET_SELECTOR, so closest()
    // walked past it to section.setup-plan and asked about the entire rail at once.
    mountRail();
    const row = rows()[2];
    expect(pickAskTarget(row.querySelector(".val"))).toBe(row);
  });

  it("resolves a click on the LABEL to the same row", () => {
    mountRail();
    const row = rows()[2];
    expect(pickAskTarget(row.querySelector("span"))).toBe(row);
  });

  it("asks about the label and value together, and nothing else from the rail", () => {
    mountRail();
    const target = pickAskTarget(rows()[2].querySelector(".val"))!;
    const question = askQuestionFor(target);

    // The pair is the unit worth asking about: "16 selected" alone is unanswerable.
    expect(question).toBe('What does "Columns to learn from 16 selected" mean?');
    // None of the rail's other content leaks into it.
    expect(question).not.toContain("Current setup");
    expect(question).not.toContain("guess whether");
    expect(question).not.toContain("Ask about this setup");
  });

  it("keeps the three rows distinct", () => {
    // Guards a future markup change that collapses or re-nests the rows.
    mountRail();
    const picked = rows().map((r) => pickAskTarget(r.querySelector(".val")));
    expect(picked).toEqual(rows());
    expect(new Set(picked).size).toBe(3);
  });

  it("still resolves the rail itself for a click outside any row", () => {
    // The change is additive: it makes rows askable without redirecting clicks that
    // legitimately land on the card's own padding.
    mountRail();
    expect(pickAskTarget(document.querySelector(".setup-plan-scroll"))).toBe(
      document.querySelector("section.setup-plan"),
    );
  });
});

describe("pickAskTarget — coarse blocks and result tables", () => {
  // These pin WHY the matching .ask-mode hover rules exist. The summary-rail block above
  // tested the pick but not the outline, and that is exactly how the two lists drifted:
  // the elements were askable for months while looking completely inert.

  it("resolves a click on an Explore Overview block's own padding to the block", () => {
    // The nasty case: hovering the heading inside highlights it, but sliding into the
    // block's own whitespace used to drop the outline while the click still asked about
    // the whole section.
    mount(`
      <section class="xp-ov-block">
        <h2 class="xp-ov-h2">Missing values</h2>
        <div class="xp-col-grid"><span>filler</span></div>
      </section>
    `);
    expect(pickAskTarget(document.querySelector(".xp-col-grid"))).toBe(
      document.querySelector(".xp-ov-block"),
    );
    // A child that matches something finer still wins — closest() stops at the nearest.
    expect(pickAskTarget(document.querySelector(".xp-ov-h2"))).toBe(
      document.querySelector(".xp-ov-h2"),
    );
  });

  it("resolves a cell in a NON-blocklisted table, e.g. the confusion matrix", () => {
    // RAW_DATA_SELECTORS covers only .xp-prev-table, table.preview and
    // [data-no-chat-context] — derived-statistic tables are deliberately left askable
    // (they carry no raw rows and are useful context). "What is this number?" on a
    // confusion-matrix cell is a question participants actually ask.
    mount(`
      <table class="mc-confusion-table">
        <thead><tr><th class="hd">Predicted yes</th></tr></thead>
        <tbody><tr><td class="cell">128</td></tr></tbody>
      </table>
    `);
    expect(pickAskTarget(document.querySelector(".cell"))).toBe(
      document.querySelector(".cell"),
    );
    expect(pickAskTarget(document.querySelector(".hd"))).toBe(document.querySelector(".hd"));
  });
});

describe("pickAskTarget — declared questions (data-ask-question)", () => {
  /** The Domain worked example's shape: a declaring frame around a raw-data table. */
  const DECLARED = "What is this example showing me, and how does it relate to my task?";
  const frame = (attrs = `data-ask-question="${DECLARED}"`) => `
    <div class="dom-example" role="img" data-no-chat-context ${attrs}>
      <div class="dom-example-head"><span class="dom-example-badge">Example</span></div>
      <table class="xp-prev-table"><tbody><tr><td class="cell">1204</td></tr></tbody></table>
    </div>
  `;

  it("picks a declaring element even inside a blocklisted subtree", () => {
    // Both click origins must resolve to the frame: inside the raw table (which
    // .xp-prev-table would otherwise refuse) and on the badge (which would otherwise
    // resolve outward and scrape the row).
    mount(frame());
    for (const selector of [".cell", ".dom-example-badge"]) {
      expect(pickAskTarget(document.querySelector(selector))).toBe(
        document.querySelector(".dom-example"),
      );
    }
  });

  it("returns the declared question verbatim — no scrape, no quoting, no locator", () => {
    mount(frame());
    const target = pickAskTarget(document.querySelector(".cell"))!;
    const question = askQuestionFor(target, "Domain");

    expect(question).toBe(DECLARED);
    // The row value is rendered inside the picked element and must not travel.
    expect(question).not.toContain("1204");
    expect(question).not.toContain("Example");
    // Neither the scrape's wrapper nor its stage locator apply to authored copy.
    expect(question.startsWith('What does "')).toBe(false);
    expect(question).not.toContain("I clicked this");
  });

  it("needs no ASK_TARGET_SELECTOR match — the attribute is the opt-in", () => {
    // A bare <div> matches nothing in ASK_TARGET_SELECTOR, so this pins that declaring
    // is decoupled from the structural selector list.
    mount(`<div class="nothing-special" data-ask-question="Why this?">x</div>`);
    expect(pickAskTarget(document.querySelector(".nothing-special"))).toBe(
      document.querySelector(".nothing-special"),
    );
  });

  it("ignores an empty or whitespace declaration and falls back to the normal path", () => {
    // On a blocklisted frame, falling back means the blocklist wins → not askable.
    mount(frame(`data-ask-question="   "`));
    expect(pickAskTarget(document.querySelector(".cell"))).toBeNull();
    document.body.innerHTML = "";

    // On an ordinary element, falling back means the scrape still works.
    mount(`<p class="plain" data-ask-question="">Ordinary copy.</p>`);
    const target = pickAskTarget(document.querySelector(".plain"))!;
    expect(askQuestionFor(target)).toBe('What does "Ordinary copy." mean?');
  });

  it("rejects an over-long declaration rather than truncating it", () => {
    // Half a sentence in the composer is worse than the element not being askable.
    mount(frame(`data-ask-question="${"x".repeat(MAX_DECLARED_ASK_CHARS + 1)}"`));
    expect(pickAskTarget(document.querySelector(".cell"))).toBeNull();
  });

  it("PRIVACY: captureScreenContext still strips a declaring frame", () => {
    // Declaring opts an element into being PICKED, never into being READ. The frame keeps
    // data-no-chat-context, so the scrape must still drop the whole subtree — and the
    // attribute value itself is not rendered text, so it can't leak either.
    const main = mount(`<p>Kept.</p>${frame()}`);
    const text = captureScreenContext(main);

    expect(text).toContain("Kept.");
    expect(text).not.toContain("1204");
    expect(text).not.toContain("Example");
    expect(text).not.toContain(DECLARED);
  });
});

describe("pickAskTarget — /run hero stat tiles", () => {
  // Markup mirrors the hero in features/run/RunResults.tsx: a `section.card.rr-hero`
  // wrapping the CTA button, the tile grid, and the "More detail" disclosure. The nesting
  // is the whole point — .card and section both match ASK_TARGET_SELECTOR, so anything
  // that fails to resolve to its own tile resolves to the ENTIRE hero.
  const hero = `
    <section class="card rr-hero">
      <div class="rr-hero-main">
        <div class="rr-hero-body">
          <div class="rr-hero-title"><span class="muted">Best model:</span> <strong class="mono">Random forest</strong></div>
        </div>
        <button class="btn btn-primary rr-cta">Test it Out!</button>
      </div>
      <div class="rr-stat-tiles">
        <div class="rr-stat-tile">
          <div class="rr-stat-label">Accuracy</div>
          <div class="rr-stat-value">90.6%</div>
          <div class="rr-stat-note">on the hold-out rows</div>
        </div>
        <div class="rr-stat-tile">
          <div class="rr-stat-label">Baseline</div>
          <div class="rr-stat-value">88.3%</div>
          <div class="rr-stat-note">always guessing the common answer</div>
        </div>
      </div>
      <div class="rr-stat-more">
        <button class="rr-stat-disclosure" aria-expanded="true" aria-controls="rr-stat-extra" data-no-ask>
          <span class="rr-stat-caret"></span>Less detail
        </button>
      </div>
    </section>
  `;

  it("resolves a click inside a tile to that tile, not the hero card", () => {
    // Regression: `.rr-stat-tile` had no ASK_TARGET_SELECTOR entry, so closest() walked
    // past it to section.card.rr-hero — the "a click on a small row quietly asks about a
    // whole card" trap the ASK_TARGET_SELECTOR docblock warns about.
    mount(hero);
    const tile = document.querySelectorAll(".rr-stat-tile")[0];
    expect(pickAskTarget(document.querySelectorAll(".rr-stat-value")[0])).toBe(tile);
    expect(pickAskTarget(document.querySelectorAll(".rr-stat-label")[0])).toBe(tile);
    expect(pickAskTarget(document.querySelectorAll(".rr-stat-note")[0])).toBe(tile);
  });

  it("gives each tile its own identity", () => {
    mount(hero);
    const [first, second] = document.querySelectorAll(".rr-stat-tile");
    expect(pickAskTarget(document.querySelectorAll(".rr-stat-value")[0])).toBe(first);
    expect(pickAskTarget(document.querySelectorAll(".rr-stat-value")[1])).toBe(second);
  });

  it("asks about the tile's own label, value and note", () => {
    mount(hero);
    const target = pickAskTarget(document.querySelectorAll(".rr-stat-value")[0])!;
    expect(askQuestionFor(target, "Run")).toBe(
      'What does "Accuracy 90.6% on the hold-out rows" mean? (I clicked this on the Run screen.)',
    );
  });

  it("refuses the More/Less detail disclosure, and does not fall back to the hero", () => {
    // The button is chrome: its text answers no question worth asking. Returning the hero
    // card instead would be the same walk-past bug in reverse, and is only NOT reached
    // here because ASK_SKIP_ATTR stops the walk — not because the hero text is long.
    mount(hero);
    expect(pickAskTarget(document.querySelector(".rr-stat-disclosure"))).toBeNull();
    // The caret <span> inside it is its own click target, hence the closest() match.
    expect(pickAskTarget(document.querySelector(".rr-stat-caret"))).toBeNull();
  });

  it("leaves every other button in the hero askable", () => {
    // The opt-out is narrow: it must not generalise to "buttons aren't askable".
    mount(hero);
    expect(pickAskTarget(document.querySelector(".rr-cta"))).toBe(
      document.querySelector(".rr-cta"),
    );
  });

  it("still READS the disclosure — ASK_SKIP_ATTR is not a privacy control", () => {
    // Unlike data-no-chat-context, this attribute only stops the PICK. The assistant may
    // legitimately need to know the extra tiles are collapsed.
    const main = mount(hero);
    expect(captureScreenContext(main)).toContain("Less detail");
  });
});
