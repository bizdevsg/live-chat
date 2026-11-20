import type { PrismaService } from "../prisma/prisma.service";

/** The conversation event written when a customer is actually handed off to the agent queue. */
export const HANDOFF_REQUESTED_EVENT = "handoff.requested";

/**
 * The single definition of "handoff" used by every dashboard number (SC-054): the number of distinct
 * conversations that logged a `handoff.requested` event inside [from, to]. It is deliberately NOT
 * derived from AiRun.handoffRequired (what the model suggested) or Conversation.handoffReason.
 */
export function countHandoffs(
  prisma: Pick<PrismaService, "conversation">,
  filter: { organizationId: string; siteId?: string; from: Date; to: Date },
) {
  return prisma.conversation.count({
    where: {
      organizationId: filter.organizationId,
      siteId: filter.siteId || undefined,
      events: { some: { type: HANDOFF_REQUESTED_EVENT, createdAt: { gte: filter.from, lte: filter.to } } },
    },
  });
}
