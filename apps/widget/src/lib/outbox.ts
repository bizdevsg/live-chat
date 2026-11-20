/**
 * Delivery state for the visitor's own messages (SC-021). A message is added optimistically as
 * "sending"; the server acknowledgement (or the socket echo) replaces it with the stored message,
 * which carries no `deliveryStatus` and therefore counts as sent. A failed request flips it to
 * "failed", where the visitor can retry. A retry always reuses the same `clientMessageId`, and the
 * API de-duplicates on (conversationId, clientMessageId), so a retry can never double-post.
 */
export type DeliveryStatus = "sending" | "sent" | "failed";

export interface OutboxMessage {
  id: string;
  clientMessageId?: string | null;
  senderType: string;
  content: string;
  conversationId: string;
  deliveryStatus?: DeliveryStatus;
}

/** Replace the message the server echoed back (matched by id or by the optimistic clientMessageId). */
export function mergeMessage<T extends OutboxMessage>(messages: T[], incoming: T): T[] {
  const existingIndex = messages.findIndex(
    (message) => message.id === incoming.id || (!!incoming.clientMessageId && message.id === incoming.clientMessageId),
  );
  if (existingIndex === -1) return [...messages, incoming];
  const next = messages.slice();
  next[existingIndex] = incoming;
  return next;
}

export function setDeliveryStatus<T extends OutboxMessage>(messages: T[], clientMessageId: string, status: DeliveryStatus): T[] {
  return messages.map((message) =>
    message.clientMessageId === clientMessageId && message.id === clientMessageId
      ? { ...message, deliveryStatus: status }
      : message,
  );
}

/** Own messages that never reached the server, oldest first. */
export function failedMessages<T extends OutboxMessage>(messages: T[]): T[] {
  return messages.filter(
    (message) => message.deliveryStatus === "failed" && message.senderType === "VISITOR" && !!message.clientMessageId,
  );
}

export function createOptimisticMessage<T extends OutboxMessage>(
  base: Omit<T, "deliveryStatus" | "id" | "clientMessageId">,
  clientMessageId: string,
  status: DeliveryStatus = "sending",
): T {
  return { ...base, id: clientMessageId, clientMessageId, deliveryStatus: status } as T;
}
