/**
 * Autoscroll geometry for the chat feed.
 *
 * The feed normally follows the bottom, but a message TALLER than the panel would
 * then be anchored by its end — its first line scrolled off the top, so the reader
 * lands mid-message. For those, scroll so the message's top sits just under the
 * panel header instead (the reference behaviour), leaving the feed's own padding as
 * the gap.
 *
 * Pure geometry so it is unit-testable: JSDOM reports every element as zero-height,
 * which makes asserting this against a real DOM unreliable.
 */

/** Gap left above a pinned message — mirrors `.chat-feed`'s 18px padding. */
export const FEED_TOP_GAP = 18;

/**
 * Slack allowed before a message counts as "taller than the panel". A message a few
 * pixels short of the viewport still reads fine anchored at the bottom; pinning it
 * would leave a pointless sliver of empty space.
 */
const FIT_TOLERANCE = 8;

export interface ScrollGeometry {
  /** `scrollTop` of the feed right now. */
  scrollTop: number;
  /** Full scrollable height of the feed (`scrollHeight`). */
  scrollHeight: number;
  /** Visible height of the feed (`clientHeight`). */
  clientHeight: number;
  /** Distance from the feed's viewport top to the message's top (rect delta). */
  messageOffset: number;
  /** Rendered height of the message element. */
  messageHeight: number;
}

/**
 * The `scrollTop` the feed should take after new content renders.
 *
 * Taller-than-panel message → pin its top under the header (current scrollTop plus
 * how far the message sits below the viewport top, less the feed padding). Anything
 * that fits → follow the bottom, as the feed always has.
 *
 * The result is clamped to a valid scroll range so a pin can never overscroll.
 */
export function nextScrollTop(geo: ScrollGeometry): number {
  const { scrollTop, scrollHeight, clientHeight, messageOffset, messageHeight } = geo;
  const maxScrollTop = Math.max(0, scrollHeight - clientHeight);
  const fitsInPanel = messageHeight <= clientHeight - FIT_TOLERANCE;
  if (fitsInPanel) return maxScrollTop;
  const pinned = scrollTop + messageOffset - FEED_TOP_GAP;
  return Math.max(0, Math.min(pinned, maxScrollTop));
}
