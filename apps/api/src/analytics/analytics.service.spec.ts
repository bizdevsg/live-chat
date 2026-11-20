import { AnalyticsService } from "./analytics.service";

describe("AnalyticsService.agentsPerformance (SC-053)", () => {
  it("reports activeChatCount from live conversations, not from a drifted stored counter", async () => {
    const prisma = {
      user: {
        findMany: jest.fn().mockResolvedValue([
          { id: "agent-1", name: "Agent Satu", agentProfile: { availability: "ONLINE", activeChatCount: -1 } },
          { id: "agent-2", name: "Agent Dua", agentProfile: { availability: "BUSY", activeChatCount: 7 } },
        ]),
      },
      conversation: {
        groupBy: jest.fn().mockResolvedValue([{ assignedAgentId: "agent-2", _count: { _all: 2 } }]),
        count: jest.fn().mockResolvedValue(0),
      },
    };
    const service = new AnalyticsService(prisma as never);

    const result = await service.agentsPerformance("org-1");

    expect(result.map((r) => [r.agentId, r.activeChatCount])).toEqual([
      ["agent-1", 0],
      ["agent-2", 2],
    ]);
    expect(prisma.conversation.groupBy).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ organizationId: "org-1", status: "AGENT_ACTIVE", handlerType: "HUMAN" }) }),
    );
  });
});
