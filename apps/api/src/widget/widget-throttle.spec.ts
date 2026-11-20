import { WidgetController } from "./widget.controller";

/** UAT item 15: 60 back-to-back GET /widget/conversations/:id calls were all accepted. */
describe("WidgetController rate limits", () => {
  const limitOf = (handler: unknown) => Reflect.getMetadata("THROTTLER:LIMITdefault", handler as object) as number | undefined;
  const ttlOf = (handler: unknown) => Reflect.getMetadata("THROTTLER:TTLdefault", handler as object) as number | undefined;

  it("throttles GET /widget/conversations/:id to 30 requests per minute", () => {
    expect(limitOf(WidgetController.prototype.getConversation)).toBe(30);
    expect(ttlOf(WidgetController.prototype.getConversation)).toBe(60_000);
  });

  it("does not change the existing POST /widget/session limit", () => {
    expect(limitOf(WidgetController.prototype.createSession)).toBe(20);
    expect(ttlOf(WidgetController.prototype.createSession)).toBe(60_000);
  });

  it("keeps the message-send limit as it was", () => {
    expect(limitOf(WidgetController.prototype.sendMessage)).toBe(30);
  });
});
