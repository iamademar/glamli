/**
 * Chat autoscroll geometry — a message taller than the panel is anchored by its TOP
 * (just under the header) so the reader starts at its first line; anything that fits
 * keeps following the bottom.
 */
import { describe, expect, it } from "vitest";

import { FEED_TOP_GAP, nextScrollTop } from "../chatScroll";

// A panel 600px tall whose feed currently scrolls 2000px.
const PANEL = { scrollHeight: 2000, clientHeight: 600 };
const MAX_SCROLL = PANEL.scrollHeight - PANEL.clientHeight; // 1400

describe("nextScrollTop", () => {
  it("follows the bottom for a message that fits in the panel", () => {
    const target = nextScrollTop({
      ...PANEL,
      scrollTop: 900,
      messageOffset: 120,
      messageHeight: 200, // well under the 600px panel
    });
    expect(target).toBe(MAX_SCROLL);
  });

  it("pins a taller-than-panel message's top under the header", () => {
    // The message starts 300px below the feed's viewport top while scrolled to 800.
    // Its top should land at the feed padding: 800 + 300 - 18 = 1082.
    const target = nextScrollTop({
      ...PANEL,
      scrollTop: 800,
      messageOffset: 300,
      messageHeight: 900, // taller than the 600px panel
    });
    expect(target).toBe(800 + 300 - FEED_TOP_GAP);
  });

  it("leaves the feed's padding as the gap above a pinned message", () => {
    // A message already flush at the viewport top still gets nudged up by the padding
    // so it sits below the header rather than clipped against it.
    const target = nextScrollTop({
      ...PANEL,
      scrollTop: 500,
      messageOffset: 0,
      messageHeight: 900,
    });
    expect(target).toBe(500 - FEED_TOP_GAP);
  });

  it("never scrolls past the end of the feed when pinning", () => {
    const target = nextScrollTop({
      ...PANEL,
      scrollTop: 1300,
      messageOffset: 900, // would compute past the scrollable range
      messageHeight: 900,
    });
    expect(target).toBe(MAX_SCROLL);
  });

  it("never scrolls above the top of the feed", () => {
    const target = nextScrollTop({
      ...PANEL,
      scrollTop: 0,
      messageOffset: 0,
      messageHeight: 900,
    });
    expect(target).toBe(0);
  });

  it("treats a message a few pixels short of the panel as fitting", () => {
    // Just inside the tolerance — pinning here would leave a pointless sliver of space.
    const target = nextScrollTop({
      ...PANEL,
      scrollTop: 900,
      messageOffset: 40,
      messageHeight: PANEL.clientHeight - 8,
    });
    expect(target).toBe(MAX_SCROLL);
  });

  it("handles a feed shorter than its viewport (nothing to scroll)", () => {
    const target = nextScrollTop({
      scrollTop: 0,
      scrollHeight: 300,
      clientHeight: 600,
      messageOffset: 18,
      messageHeight: 200,
    });
    expect(target).toBe(0);
  });
});
