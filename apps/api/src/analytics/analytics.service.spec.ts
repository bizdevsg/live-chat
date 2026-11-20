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

describe("handoff metric consistency (SC-054)", () => {
  /** One conversation with a real handoff.requested event today; the AI also "suggested" a handoff on a run. */
  function makePrisma() {
    const conversation = {
      count: jest.fn(async ({ where }: { where: { events?: { some: { type: string } } } }) =>
        where.events?.some.type === "handoff.requested" ? 1 : 3,
      ),
    };
    return {
      conversation,
      ticket: { count: jest.fn().mockResolvedValue(0) },
      lead: { count: jest.fn().mockResolvedValue(0) },
      aiRun: {
        findMany: jest.fn().mockResolvedValue([
          { confidence: 0.9, latencyMs: 100, handoffRequired: true },
          { confidence: 0.8, latencyMs: 120, handoffRequired: true },
        ]),
      },
    };
  }

  it("counts handoff.requested events for the analytics overview", async () => {
    const prisma = makePrisma();
    const service = new AnalyticsService(prisma as never);
    const overview = await service.overview({ organizationId: "org-1" });
    expect(overview.handoffCount).toBe(1);
    expect(overview.handoffRate).toBeCloseTo(1 / 3);
    const handoffCall = prisma.conversation.count.mock.calls.find(([arg]) => arg.where.events);
    expect(handoffCall?.[0].where.events?.some).toMatchObject({ type: "handoff.requested", createdAt: { gte: expect.any(Date), lte: expect.any(Date) } });
  });

  it("uses the identical definition as the admin overview card for the same window", async () => {
    const { OverviewController } = await import("../admin/overview.controller");
    const prismaA = makePrisma();
    const prismaB = {
      ...makePrisma(),
      agentProfile: { findMany: jest.fn().mockResolvedValue([]) },
      customerFeedback: { aggregate: jest.fn().mockResolvedValue({ _avg: { score: null } }) },
    };
    (prismaB.conversation as unknown as { groupBy: jest.Mock }).groupBy = jest.fn().mockResolvedValue([]);
    const controller = new OverviewController(prismaB as never, {} as never, {} as never, { connectedDashboardUserIds: jest.fn().mockResolvedValue([]) } as never);

    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const analytics = await new AnalyticsService(prismaA as never).overview({ organizationId: "org-1", from: startOfDay, to: new Date() });
    const overview = await controller.overview({ organizationId: "org-1" } as never);

    expect(analytics.handoffCount).toBe(1);
    expect(overview.data.handoffCount).toBe(1); // previously 0 vs 1 for the same day
  });

  it("reports the model's suggestion separately as aiSuggestedHandoffCount", async () => {
    const service = new AnalyticsService(makePrisma() as never);
    const ai = await service.aiPerformance({ organizationId: "org-1" });
    expect(ai.aiSuggestedHandoffCount).toBe(2);
    expect(ai.handoffCount).toBe(2); // legacy alias
  });
});
