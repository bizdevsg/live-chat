/**
 * Pure helpers for the chat transcript's "stick to the bottom" behaviour. Kept free of DOM and
 * React so the decisions can be unit-tested; MessageList wires them to the real scroll container.
 */

/** How close (px) to the bottom still counts as "following the conversation". */
export const NEAR_BOTTOM_THRESHOLD = 80;

export interface ScrollMetrics {
  scrollTop: number;
  scrollHeight: number;
  clientHeight: number;
}

/** Distance in px between the visible bottom edge and the end of the content (never negative). */
export function distanceFromBottom({ scrollTop, scrollHeight, clientHeight }: ScrollMetrics): number {
  return Math.max(0, scrollHeight - scrollTop - clientHeight);
}

/** True when the reader is at, or within `threshold` px of, the newest message. */
export function isNearBottom(metrics: ScrollMetrics, threshold = NEAR_BOTTOM_THRESHOLD): boolean {
  return distanceFromBottom(metrics) <= threshold;
}

/**
 * Whether a new message / indicator change should pull the view to the bottom. The visitor's own
 * message always does; otherwise only when they were already following the conversation, so a
 * reader who scrolled up to re-read an earlier reply isn't yanked away.
 */
export function shouldScrollToBottom(input: { followingBottom: boolean; lastMessageIsOwn: boolean }): boolean {
  return input.lastMessageIsOwn || input.followingBottom;
}

/**
 * Smooth scrolling only for short hops. A long jump (a tall list-heavy reply) animates for a long
 * time while the layout is still changing under it, which can stop the animation midway; those
 * jump instantly. The first paint of a conversation never animates.
 */
export function pickScrollBehavior(metrics: ScrollMetrics, options: { initial?: boolean } = {}): "auto" | "smooth" {
  if (options.initial) return "auto";
  return distanceFromBottom(metrics) <= metrics.clientHeight ? "smooth" : "auto";
}
