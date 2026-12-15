import { describe, expect, it } from "vitest";
import { distanceFromBottom, isNearBottom, pickScrollBehavior, shouldScrollToBottom } from "./scroll";

const viewport = 500;

describe("distanceFromBottom / isNearBottom", () => {
  it("is 0 at the very bottom", () => {
    expect(distanceFromBottom({ scrollTop: 1500, scrollHeight: 2000, clientHeight: viewport })).toBe(0);
    expect(isNearBottom({ scrollTop: 1500, scrollHeight: 2000, clientHeight: viewport })).toBe(true);
  });

  it("never reports a negative distance (fractional scrollTop / overscroll)", () => {
    expect(distanceFromBottom({ scrollTop: 1500.5, scrollHeight: 2000, clientHeight: viewport })).toBe(0);
  });

  it("treats a small gap as still following the conversation", () => {
    expect(isNearBottom({ scrollTop: 1440, scrollHeight: 2000, clientHeight: viewport })).toBe(true); // 60px up
  });

  it("treats a reader far up the transcript as not following", () => {
    expect(isNearBottom({ scrollTop: 200, scrollHeight: 2000, clientHeight: viewport })).toBe(false);
  });

  it("a short transcript that fits the viewport is always at the bottom", () => {
    expect(isNearBottom({ scrollTop: 0, scrollHeight: 300, clientHeight: viewport })).toBe(true);
  });
});

describe("shouldScrollToBottom", () => {
  it("follows new messages while the reader is at the bottom", () => {
    expect(shouldScrollToBottom({ followingBottom: true, lastMessageIsOwn: false })).toBe(true);
  });

  it("does not yank a reader who scrolled up to re-read an earlier reply", () => {
    expect(shouldScrollToBottom({ followingBottom: false, lastMessageIsOwn: false })).toBe(false);
  });

  it("always scrolls for the visitor's own message", () => {
    expect(shouldScrollToBottom({ followingBottom: false, lastMessageIsOwn: true })).toBe(true);
  });
});

describe("pickScrollBehavior", () => {
  it("never animates the first paint", () => {
    expect(pickScrollBehavior({ scrollTop: 0, scrollHeight: 4000, clientHeight: viewport }, { initial: true })).toBe("auto");
  });

  it("animates a short hop (a short reply)", () => {
    expect(pickScrollBehavior({ scrollTop: 1300, scrollHeight: 2000, clientHeight: viewport })).toBe("smooth"); // 200px
  });

  it("jumps instantly for a long hop (a tall list-heavy reply), which smooth scrolling can leave stranded midway", () => {
    expect(pickScrollBehavior({ scrollTop: 600, scrollHeight: 2600, clientHeight: viewport })).toBe("auto"); // 1500px
  });
});
