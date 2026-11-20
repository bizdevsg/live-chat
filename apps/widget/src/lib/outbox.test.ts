import { describe, expect, it } from "vitest";
import { createOptimisticMessage, failedMessages, mergeMessage, setDeliveryStatus, type OutboxMessage } from "./outbox";

const base = { conversationId: "c1", senderType: "VISITOR", content: "halo" };

describe("outbox", () => {
  it("adds an optimistic message as sending and marks it failed", () => {
    const optimistic = createOptimisticMessage<OutboxMessage>(base, "m1");
    expect(optimistic).toMatchObject({ id: "m1", clientMessageId: "m1", deliveryStatus: "sending" });
    const failed = setDeliveryStatus([optimistic], "m1", "failed");
    expect(failed[0]?.deliveryStatus).toBe("failed");
    expect(failedMessages(failed)).toHaveLength(1);
  });

  it("replaces the optimistic message with the stored one and drops the failed state", () => {
    const failed = setDeliveryStatus([createOptimisticMessage<OutboxMessage>(base, "m1")], "m1", "failed");
    const stored: OutboxMessage = { ...base, id: "srv-1", clientMessageId: "m1" };
    const merged = mergeMessage(failed, stored);
    expect(merged).toEqual([stored]);
    expect(failedMessages(merged)).toHaveLength(0);
  });

  it("does not duplicate when the same server message arrives twice (socket echo + response)", () => {
    const stored: OutboxMessage = { ...base, id: "srv-1", clientMessageId: "m1" };
    const once = mergeMessage([createOptimisticMessage<OutboxMessage>(base, "m1")], stored);
    expect(mergeMessage(once, stored)).toHaveLength(1);
  });

  it("only reports the visitor's own failed messages, in order", () => {
    const a = setDeliveryStatus([createOptimisticMessage<OutboxMessage>(base, "a")], "a", "failed")[0]!;
    const b = setDeliveryStatus([createOptimisticMessage<OutboxMessage>(base, "b")], "b", "failed")[0]!;
    const ai: OutboxMessage = { ...base, id: "x", senderType: "AI", deliveryStatus: "failed" };
    expect(failedMessages([a, ai, b]).map((m) => m.id)).toEqual(["a", "b"]);
  });

  it("keeps the same clientMessageId when retrying", () => {
    const failed = setDeliveryStatus([createOptimisticMessage<OutboxMessage>(base, "m1")], "m1", "failed");
    const retrying = setDeliveryStatus(failed, "m1", "sending");
    expect(retrying[0]).toMatchObject({ id: "m1", clientMessageId: "m1", deliveryStatus: "sending" });
  });
});
