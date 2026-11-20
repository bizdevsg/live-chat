import { ConversationStatus, HandlerType } from "@solidchat/shared";
import { ConversationsService } from "./conversations.service";

type Row = Record<string, unknown>;

/** Evaluates the small subset of Prisma `where` operators the service uses. */
function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, cond]) => {
    const value = row[key];
    if (cond && typeof cond === "object" && !(cond instanceof Date)) {
      const c = cond as Record<string, unknown>;
      if ("lt" in c) return (value as number) < (c.lt as number);
      if ("gt" in c) return (value as number) > (c.gt as number);
      if ("gte" in c) return (value as number) >= (c.gte as number);
      if ("not" in c) return value !== c.not;
      if ("in" in c) return (c.in as unknown[]).includes(value);
    }
    return value === cond;
  });
}

function applyData(row: Row, data: Row) {
  for (const [key, val] of Object.entries(data)) {
    if (val && typeof val === "object" && !(val instanceof Date)) {
      const op = val as Record<string, number>;
      if ("increment" in op) row[key] = (row[key] as number) + op.increment!;
      else if ("decrement" in op) row[key] = (row[key] as number) - op.decrement!;
      else row[key] = val;
    } else {
      row[key] = val;
    }
  }
}

/** SC-053: the agent's activeChatCount must follow the conversations they really hold. */
describe("ConversationsService agent workload counter", () => {
  function setup(opts: { startCount?: number; status?: string; handlerType?: string; assignedAgentId?: string | null } = {}) {
    const conversation: Row = {
      id: "conv-1",
      organizationId: "org-1",
      siteId: "site-1",
      assignedAgentId: opts.assignedAgentId ?? null,
      assignedTeamId: null,
      status: opts.status ?? ConversationStatus.AI_ACTIVE,
      handlerType: opts.handlerType ?? HandlerType.AI,
    };
    const profiles: Record<string, Row> = {
      "agent-1": { userId: "agent-1", activeChatCount: opts.startCount ?? 0, maxConcurrentChats: 5, availability: "ONLINE" },
      "agent-2": { userId: "agent-2", activeChatCount: 0, maxConcurrentChats: 5, availability: "ONLINE" },
    };
    const history: number[] = [];
    const track = () => history.push(profiles["agent-1"]!.activeChatCount as number);

    const prisma = {
      conversation: {
        findUnique: jest.fn(async () => ({ ...conversation })),
        update: jest.fn(async ({ data }: { data: Row }) => {
          applyData(conversation, data);
          return { ...conversation };
        }),
        updateMany: jest.fn(async ({ where, data }: { where: Row; data: Row }) => {
          if (!matches(conversation, where)) return { count: 0 };
          applyData(conversation, data);
          return { count: 1 };
        }),
        count: jest.fn(async ({ where }: { where: Row }) => (matches(conversation, where) ? 1 : 0)),
      },
      agentProfile: {
        upsert: jest.fn(async ({ where, update, create }: { where: { userId: string }; update: Row; create: Row }) => {
          if (profiles[where.userId]) applyData(profiles[where.userId]!, update);
          else profiles[where.userId] = { maxConcurrentChats: 5, availability: "ONLINE", activeChatCount: 0, ...create };
          track();
          return profiles[where.userId];
        }),
        update: jest.fn(async ({ where, data }: { where: { userId: string }; data: Row }) => {
          applyData(profiles[where.userId]!, data);
          track();
          return profiles[where.userId];
        }),
        updateMany: jest.fn(async ({ where, data }: { where: Row; data: Row }) => {
          const profile = profiles[where.userId as string];
          if (!profile || !matches(profile, where)) return { count: 0 };
          applyData(profile, data);
          track();
          return { count: 1 };
        }),
        findUnique: jest.fn(async ({ where }: { where: { userId: string } }) => profiles[where.userId] ?? null),
        findFirst: jest.fn(async ({ where }: { where: { userId: string } }) => profiles[where.userId] ?? null),
      },
      conversationAssignment: { create: jest.fn().mockResolvedValue({}) },
      conversationParticipant: { create: jest.fn().mockResolvedValue({}) },
      user: { findUnique: jest.fn().mockResolvedValue({ name: "Agent" }) },
      $transaction: jest.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
    };

    const service = new ConversationsService(
      prisma as never,
      { toConversation: jest.fn(), toTeam: jest.fn(), toAgent: jest.fn(), toSite: jest.fn() } as never,
      { record: jest.fn() } as never,
      { record: jest.fn() } as never,
      { notifyAgent: jest.fn(), notifyTeam: jest.fn(), notifyOrganization: jest.fn() } as never,
      { getJob: jest.fn(), add: jest.fn() } as never,
    );
    for (const name of [
      "safelyCancelAgentReplyTimeout",
      "safelyCancelAiInactivityTimeout",
      "safelyRefreshAiInactivityTimeout",
      "safelyRefreshAgentReplyTimeout",
      "safelyScheduleClaraWebhook",
      "postSystemMessage",
      "tryAutoAssign",
    ]) {
      jest.spyOn(service as never, name as never).mockResolvedValue(undefined as never);
    }
    jest.spyOn(service, "logEvent").mockResolvedValue(undefined);

    const count = (agent = "agent-1") => profiles[agent]!.activeChatCount as number;
    return { service, count, history, conversation };
  }

  it("take over -> return to AI -> take over -> resolve ends at 0 and never goes negative", async () => {
    const { service, count, history } = setup();
    await service.takeover("conv-1", "agent-1");
    expect(count()).toBe(1);
    await service.returnToAi("conv-1", "agent-1");
    expect(count()).toBe(0);
    await service.takeover("conv-1", "agent-1");
    expect(count()).toBe(1);
    await service.resolve("conv-1", "agent-1");

    expect(count()).toBe(0);
    expect(Math.min(...history)).toBeGreaterThanOrEqual(0);
  });

  it("a repeated takeover does not add a second slot", async () => {
    const { service, count } = setup();
    await service.takeover("conv-1", "agent-1");
    await service.takeover("conv-1", "agent-1");
    expect(count()).toBe(1);
  });

  it("returning to AI or resolving twice does not release twice", async () => {
    const { service, count } = setup();
    await service.takeover("conv-1", "agent-1");
    await service.returnToAi("conv-1", "agent-1");
    await service.returnToAi("conv-1", "agent-1");
    expect(count()).toBe(0);

    await service.takeover("conv-1", "agent-1");
    await service.resolve("conv-1", "agent-1");
    await service.close("conv-1", "SYSTEM");
    expect(count()).toBe(0);
  });

  it("resolve -> reopen -> resolve is balanced, and reopening an active chat adds nothing", async () => {
    const { service, count } = setup();
    await service.takeover("conv-1", "agent-1");
    await service.resolve("conv-1", "agent-1");
    expect(count()).toBe(0);
    await service.reopen("conv-1", "agent-1");
    expect(count()).toBe(1);
    await service.reopen("conv-1", "agent-1");
    expect(count()).toBe(1);
    await service.resolve("conv-1", "agent-1");
    expect(count()).toBe(0);
  });

  it("transferring to another agent moves the slot", async () => {
    const { service, count } = setup();
    await service.takeover("conv-1", "agent-1");
    await service.transfer("conv-1", "agent-1", { toAgentId: "agent-2" });
    expect(count("agent-1")).toBe(0);
    expect(count("agent-2")).toBe(1);
  });

  it("re-assigning a chat that was already resolved does not release the old agent a second time", async () => {
    const { service, count } = setup();
    await service.takeover("conv-1", "agent-1");
    await service.resolve("conv-1", "agent-1");
    await service.takeover("conv-1", "agent-2");
    expect(count("agent-1")).toBe(0);
  });

  it("heals a counter that was already wrong (-1) on the next transition", async () => {
    const { service, count } = setup({ startCount: -1 });
    await service.takeover("conv-1", "agent-1");
    expect(count()).toBe(1);
    await service.resolve("conv-1", "agent-1");
    expect(count()).toBe(0);
  });
});
