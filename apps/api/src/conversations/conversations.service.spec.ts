import { ConversationStatus, HandlerType, MessageType, SenderType } from "@solidchat/shared";
import { ConversationsService } from "./conversations.service";

describe("ConversationsService.autoReturnToAiOnAgentTimeout", () => {
  function createService(overrides?: {
    conversation?: Partial<{
      id: string;
      organizationId: string;
      siteId: string;
      assignedAgentId: string | null;
      assignedTeamId: string | null;
      status: string;
      handlerType: string;
    }> | null;
    agentReply?: { id: string } | null;
    flipCount?: number;
  }) {
    const conversation =
      overrides?.conversation === null
        ? null
        : {
            id: "conv-1",
            organizationId: "org-1",
            siteId: "site-1",
            assignedAgentId: "agent-1",
            assignedTeamId: "team-1",
            status: ConversationStatus.AGENT_ACTIVE,
            handlerType: HandlerType.HUMAN,
            ...overrides?.conversation,
          };

    const prisma = {
      conversation: {
        findUnique: jest.fn().mockResolvedValue(conversation),
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: overrides?.flipCount ?? 1 }),
        count: jest.fn().mockResolvedValue(0),
      },
      siteSettings: {
        findUnique: jest.fn().mockResolvedValue({ agentReplyTimeoutSeconds: 60 }),
      },
      message: {
        findFirst: jest.fn().mockResolvedValue(overrides?.agentReply ?? null),
      },
      agentProfile: {
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
    };

    const realtime = {
      toConversation: jest.fn(),
      toTeam: jest.fn(),
      toAgent: jest.fn(),
      toSite: jest.fn(),
    };

    const queue = {
      getJob: jest.fn().mockResolvedValue({
        remove: jest.fn().mockResolvedValue(undefined),
      }),
      add: jest.fn(),
    };

    const service = new ConversationsService(
      prisma as never,
      realtime as never,
      { record: jest.fn() } as never,
      { record: jest.fn() } as never,
      {
        notifyAgent: jest.fn(),
        notifyTeam: jest.fn(),
        notifyOrganization: jest.fn(),
      } as never,
      queue as never,
    );

    jest.spyOn(service, "logEvent").mockResolvedValue(undefined);
    jest.spyOn(service, "postMessage").mockResolvedValue({
      message: {
        id: "msg-system-1",
        conversationId: "conv-1",
        senderType: SenderType.SYSTEM,
        senderId: null,
        replyToMessageId: null,
        content: "activity",
        messageType: MessageType.SYSTEM,
        isInternal: false,
        createdAt: new Date(),
        updatedAt: new Date(),
        deletedAt: null,
        contentSanitized: "activity",
        clientMessageId: null,
        aiRunId: null,
        metadata: null,
        senderName: null,
        attachments: [],
      },
      sensitiveDataDetected: false,
      promptInjectionDetected: false,
      created: true,
    });

    return { service, prisma, realtime, queue };
  }

  it("returns conversation to AI and posts a system activity when agent stays silent", async () => {
    const { service, prisma, realtime, queue } = createService();

    const restored = await service.autoReturnToAiOnAgentTimeout("conv-1", new Date("2026-09-01T10:00:00.000Z"));

    expect(restored).toBe(true);
    expect(queue.add).toHaveBeenCalledTimes(3);
    expect(queue.add).toHaveBeenCalledWith(
      "conversation-inactivity",
      expect.objectContaining({ conversationId: "conv-1", kind: "close", activityStartedAt: expect.any(String) }),
      expect.objectContaining({ delay: 600_000 }),
    );
    expect(prisma.conversation.updateMany).toHaveBeenCalledWith({
      where: {
        id: "conv-1",
        handlerType: { not: HandlerType.AI },
        status: { in: [ConversationStatus.QUEUED, ConversationStatus.WAITING_AGENT, ConversationStatus.AGENT_ACTIVE] },
      },
      data: { assignedAgentId: null, handlerType: HandlerType.AI, status: ConversationStatus.AI_ACTIVE },
    });
    // The release is guarded so the counter can never go below zero.
    expect(prisma.agentProfile.updateMany).toHaveBeenCalledWith({
      where: { userId: "agent-1", activeChatCount: { gt: 0 } },
      data: { activeChatCount: { decrement: 1 } },
    });
    expect(service.logEvent).toHaveBeenCalledWith("conv-1", "conversation.auto_returned_to_ai", "SYSTEM", null, { timeoutMs: 60_000 });
    expect(service.postMessage).toHaveBeenCalledWith({
      conversationId: "conv-1",
      senderType: SenderType.SYSTEM,
      content: "Agent sedang sibuk, AI kembali membantu percakapan ini.",
      messageType: MessageType.SYSTEM,
    });
    expect(realtime.toConversation).toHaveBeenCalledWith("conv-1", "conversation:updated", {
      conversationId: "conv-1",
      assignedAgentId: null,
      handlerType: HandlerType.AI,
      status: ConversationStatus.AI_ACTIVE,
    });
  });

  it("does nothing when an agent reply already exists after the timeout started", async () => {
    const { service, prisma } = createService({ agentReply: { id: "msg-agent-1" } });

    const restored = await service.autoReturnToAiOnAgentTimeout("conv-1", new Date("2026-09-01T10:00:00.000Z"));

    expect(restored).toBe(false);
    expect(prisma.conversation.updateMany).not.toHaveBeenCalled();
    expect(service.postMessage).not.toHaveBeenCalled();
  });

  it("does not post the notice twice when another caller already flipped the conversation", async () => {
    const { service, prisma } = createService({ flipCount: 0 });

    const restored = await service.autoReturnToAiOnAgentTimeout("conv-1", new Date("2026-09-01T10:00:00.000Z"));

    expect(restored).toBe(false);
    expect(prisma.conversation.updateMany).toHaveBeenCalled();
    expect(service.postMessage).not.toHaveBeenCalled();
    expect(service.logEvent).not.toHaveBeenCalled();
  });

  it("rejects resolve when the conversation has not been taken over by the agent", async () => {
    const { service, prisma } = createService({
      conversation: {
        assignedAgentId: null,
        status: ConversationStatus.AI_ACTIVE,
        handlerType: HandlerType.AI,
      },
    });

    await expect(service.resolve("conv-1", "agent-1")).rejects.toThrow(
      "Chat harus di-takeover agent terlebih dahulu sebelum bisa diselesaikan.",
    );
    expect(prisma.conversation.update).not.toHaveBeenCalled();
    expect(service.logEvent).not.toHaveBeenCalledWith("conv-1", "conversation.resolved", "USER", "agent-1", {});
  });

  it("allows resolve after the assigned agent has taken over the conversation", async () => {
    const { service, prisma, realtime } = createService();

    await service.resolve("conv-1", "agent-1");

    expect(prisma.conversation.update).toHaveBeenCalledWith({
      where: { id: "conv-1" },
      data: { status: ConversationStatus.RESOLVED, resolvedAt: expect.any(Date) },
    });
    expect(service.logEvent).toHaveBeenCalledWith("conv-1", "conversation.resolved", "USER", "agent-1", {});
    expect(realtime.toConversation).toHaveBeenCalledWith("conv-1", "conversation:updated", {
      conversationId: "conv-1",
      status: ConversationStatus.RESOLVED,
    });
  });
});

describe("ConversationsService.requestAgent (agents handle up to 5 concurrent chats)", () => {
  function createService(opts?: {
    onlineAgents?: Array<{ userId: string; activeChatCount: number; maxConcurrentChats: number }>;
    reserveCount?: number;
    claimCount?: number;
  }) {
    const conversation = {
      id: "conv-1",
      organizationId: "org-1",
      siteId: "site-1",
      intent: null,
      assignedAgentId: null as string | null,
      assignedTeamId: "team-1" as string | null,
      status: ConversationStatus.AI_ACTIVE,
      handlerType: HandlerType.AI,
    };
    const onlineAgent = opts?.onlineAgents?.[0];

    const prisma = {
      conversation: {
        findUnique: jest.fn().mockResolvedValue(conversation),
        update: jest.fn().mockResolvedValue(conversation),
        updateMany: jest.fn().mockResolvedValue({ count: opts?.claimCount ?? 1 }),
        count: jest.fn().mockResolvedValue(5),
      },
      handoffRule: { findFirst: jest.fn().mockResolvedValue(null) },
      routingRule: { findMany: jest.fn().mockResolvedValue([]) },
      team: {
        findFirst: jest.fn().mockResolvedValue({ id: "team-1", isActive: true }),
        findUnique: jest.fn().mockResolvedValue({ id: "team-1" }),
      },
      site: { findUnique: jest.fn().mockResolvedValue({ organizationId: "org-1" }) },
      message: { findFirst: jest.fn().mockResolvedValue(null) },
      siteSettings: { findUnique: jest.fn().mockResolvedValue({ agentReplyTimeoutSeconds: 60 }) },
      teamMember: {
        findMany: jest.fn().mockResolvedValue(
          (opts?.onlineAgents ?? []).map((a) => ({
            userId: a.userId,
            user: { agentProfile: { availability: "ONLINE", activeChatCount: a.activeChatCount, maxConcurrentChats: a.maxConcurrentChats } },
          })),
        ),
      },
      agentProfile: {
        findFirst: jest.fn().mockResolvedValue(onlineAgent ? { userId: onlineAgent.userId } : null),
        updateMany: jest.fn().mockResolvedValue({ count: opts?.reserveCount ?? 1 }),
        update: jest.fn().mockResolvedValue({}),
        upsert: jest.fn().mockResolvedValue({}),
        findUnique: jest.fn().mockResolvedValue({ maxConcurrentChats: 5 }),
      },
      conversationAssignment: { create: jest.fn().mockResolvedValue({}) },
      conversationParticipant: { create: jest.fn().mockResolvedValue({}) },
      user: { findUnique: jest.fn().mockResolvedValue({ name: "Agent Satu" }) },
      $transaction: jest.fn().mockResolvedValue([]),
    };

    const realtime = { toConversation: jest.fn(), toTeam: jest.fn(), toAgent: jest.fn(), toSite: jest.fn() };
    const queue = { getJob: jest.fn().mockResolvedValue({ remove: jest.fn().mockResolvedValue(undefined) }), add: jest.fn() };
    const notifications = { notifyAgent: jest.fn(), notifyTeam: jest.fn(), notifyOrganization: jest.fn() };

    const service = new ConversationsService(
      prisma as never,
      realtime as never,
      { record: jest.fn() } as never,
      { record: jest.fn() } as never,
      notifications as never,
      queue as never,
    );
    jest.spyOn(service, "logEvent").mockResolvedValue(undefined);
    jest.spyOn(service, "postMessage").mockResolvedValue({
      message: { id: "m1" },
      sensitiveDataDetected: false,
      promptInjectionDetected: false,
    } as never);

    return { service, prisma, realtime, notifications, queue };
  }

  it("queues a visitor for manual pickup even when an agent is free", async () => {
    const { service, prisma } = createService({
      onlineAgents: [{ userId: "agent-1", activeChatCount: 0, maxConcurrentChats: 5 }],
      reserveCount: 1,
    });

    await service.requestAgent("conv-1", "CUSTOMER_REQUESTED_HUMAN", "USER_BUTTON");

    expect(prisma.conversation.update).toHaveBeenCalledWith({
      where: { id: "conv-1" },
      data: { status: ConversationStatus.QUEUED, handlerType: HandlerType.NONE, assignedAgentId: null },
    });
    expect(prisma.agentProfile.updateMany).not.toHaveBeenCalled();
    expect(service.logEvent).toHaveBeenCalledWith("conv-1", "handoff.requested", "SYSTEM", null, {
      reason: "CUSTOMER_REQUESTED_HUMAN",
      source: "USER_BUTTON",
      teamId: "team-1",
      outcome: "queued",
    });
  });

  it("keeps the AI conversation active and notifies the visitor when no agent is online", async () => {
    const { service, prisma } = createService();

    await service.requestAgent("conv-1", "CUSTOMER_REQUESTED_HUMAN", "USER_BUTTON");

    expect(service.postMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: "conv-1",
        senderType: "SYSTEM",
        content: "Maaf kak, saat ini belum ada agent yang online. Saya tetap siap bantu pertanyaan lainnya ya.",
      }),
    );
    expect(prisma.conversation.update).not.toHaveBeenCalled();
  });

  it("restarts the AI inactivity timers when no agent is online", async () => {
    const { service, queue } = createService();

    await service.requestAgent("conv-1", "CUSTOMER_REQUESTED_HUMAN", "USER_BUTTON");

    const kinds = queue.add.mock.calls.filter(([name]) => name === "conversation-inactivity").map(([, data]) => data.kind);
    expect(kinds.sort()).toEqual(["close", "closing-warning", "reminder"]);
  });

  it("restarts the AI inactivity timers when no team can take the handoff", async () => {
    const { service, queue } = createService({ onlineAgents: [{ userId: "agent-1", activeChatCount: 0, maxConcurrentChats: 5 }] });
    jest
      .spyOn(service as unknown as { resolveTeamForHandoff: () => Promise<null> }, "resolveTeamForHandoff")
      .mockResolvedValue(null);

    await service.requestAgent("conv-1", "CUSTOMER_REQUESTED_HUMAN", "USER_BUTTON");

    const kinds = queue.add.mock.calls.filter(([name]) => name === "conversation-inactivity").map(([, data]) => data.kind);
    expect(kinds.sort()).toEqual(["close", "closing-warning", "reminder"]);
  });

  it("queues the visitor for manual pickup when every agent is at capacity", async () => {
    const { service, prisma, notifications } = createService({
      onlineAgents: [{ userId: "agent-1", activeChatCount: 5, maxConcurrentChats: 5 }],
    });

    await service.requestAgent("conv-1", "CUSTOMER_REQUESTED_HUMAN");

    expect(prisma.conversation.update).toHaveBeenCalledWith({
      where: { id: "conv-1" },
      data: { status: ConversationStatus.QUEUED, handlerType: HandlerType.NONE, assignedAgentId: null },
    });
    expect(service.logEvent).toHaveBeenCalledWith("conv-1", "handoff.requested", "SYSTEM", null, {
      reason: "CUSTOMER_REQUESTED_HUMAN",
      source: "UNKNOWN",
      teamId: "team-1",
      outcome: "queued",
    });
    expect(notifications.notifyTeam).toHaveBeenCalledWith(
      "team-1",
      "NEW_WAITING_CONVERSATION",
      expect.any(String),
      expect.any(String),
      { conversationId: "conv-1" },
    );
  });

  it("rejects a manual accept when the agent is already at capacity", async () => {
    const { service } = createService({ reserveCount: 0 });

    await expect(service.accept("conv-1", "agent-1")).rejects.toThrow("jumlah chat maksimum");
  });

  it("repairs a stale workload counter before rejecting a manual accept", async () => {
    const { service, prisma } = createService();
    prisma.conversation.count.mockResolvedValue(0);
    let reservationAttempts = 0;
    prisma.agentProfile.updateMany.mockImplementation((input: { data: { activeChatCount: number | { increment: number } } }) => {
      if (input.data.activeChatCount === 0) return Promise.resolve({ count: 1 });
      return Promise.resolve({ count: reservationAttempts++ === 0 ? 0 : 1 });
    });

    await expect(service.accept("conv-1", "agent-1")).resolves.toBeDefined();

    expect(prisma.agentProfile.updateMany).toHaveBeenCalledWith({
      where: { userId: "agent-1", activeChatCount: { gte: 5 } },
      data: { activeChatCount: 0 },
    });
  });

  it("claims the conversation atomically on a single accept", async () => {
    const { service, prisma } = createService();

    await service.accept("conv-1", "agent-9");

    expect(prisma.conversation.updateMany).toHaveBeenCalledWith({
      where: { id: "conv-1", assignedAgentId: null },
      data: expect.objectContaining({ assignedAgentId: "agent-9", status: ConversationStatus.AGENT_ACTIVE }),
    });
    expect(prisma.conversationAssignment.create).toHaveBeenCalled();
  });

  it("starts a fresh reply timeout when an agent accepts a conversation", async () => {
    const { service, prisma, queue } = createService();
    const oldStartedAt = "2026-09-01T10:00:00.000Z";
    prisma.conversation.findUnique
      .mockResolvedValueOnce({
        id: "conv-1",
        organizationId: "org-1",
        siteId: "site-1",
        assignedAgentId: null,
        assignedTeamId: "team-1",
        status: ConversationStatus.QUEUED,
        handlerType: HandlerType.NONE,
      })
      .mockResolvedValue({
        id: "conv-1",
        organizationId: "org-1",
        siteId: "site-1",
        assignedAgentId: "agent-9",
        assignedTeamId: "team-1",
        status: ConversationStatus.AGENT_ACTIVE,
        handlerType: HandlerType.HUMAN,
      });
    queue.getJob.mockResolvedValue({
      data: { timeoutStartedAt: oldStartedAt },
      remove: jest.fn().mockResolvedValue(undefined),
    });

    const beforeAccept = Date.now();
    await service.accept("conv-1", "agent-9");

    const timeoutJob = queue.add.mock.calls.find(([name]) => name === "agent-reply-timeout");
    expect(timeoutJob).toBeDefined();
    const timeoutStartedAt = (timeoutJob?.[1] as { timeoutStartedAt: string }).timeoutStartedAt;
    expect(timeoutStartedAt).not.toBe(oldStartedAt);
    expect(new Date(timeoutStartedAt).getTime()).toBeGreaterThanOrEqual(beforeAccept);
  });

  it("tells the losing agent the chat is already taken when two accepts race", async () => {
    // The other agent's conditional UPDATE already flipped assignedAgentId, so this one matches 0 rows.
    const { service, prisma } = createService({ claimCount: 0 });

    await expect(service.accept("conv-1", "agent-2")).rejects.toThrow("Percakapan sudah diambil oleh agent lain");
    // Slot reserved for the losing attempt is handed back.
    expect(prisma.agentProfile.updateMany).toHaveBeenCalledWith({
      where: { userId: "agent-2", activeChatCount: { gt: 0 } },
      data: { activeChatCount: { decrement: 1 } },
    });
  });
});

describe("ConversationsService.returnToAi", () => {
  it("restarts the AI inactivity timers when an agent hands the conversation back", async () => {
    const conversation = {
      id: "conv-1",
      organizationId: "org-1",
      siteId: "site-1",
      assignedAgentId: "agent-1",
      assignedTeamId: "team-1",
      status: ConversationStatus.AGENT_ACTIVE,
      handlerType: HandlerType.HUMAN,
    };
    const prisma = {
      conversation: { findUnique: jest.fn().mockResolvedValue(conversation), update: jest.fn().mockResolvedValue(conversation), count: jest.fn().mockResolvedValue(0) },
      agentProfile: { update: jest.fn().mockResolvedValue({}), updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
    };
    const queue = { getJob: jest.fn().mockResolvedValue(null), add: jest.fn() };
    const service = new ConversationsService(
      prisma as never,
      { toConversation: jest.fn(), toTeam: jest.fn(), toAgent: jest.fn(), toSite: jest.fn() } as never,
      { record: jest.fn() } as never,
      { record: jest.fn() } as never,
      { notifyAgent: jest.fn(), notifyTeam: jest.fn(), notifyOrganization: jest.fn() } as never,
      queue as never,
    );
    jest.spyOn(service, "logEvent").mockResolvedValue(undefined);
    jest.spyOn(service, "postMessage").mockResolvedValue({ message: { id: "m1" } } as never);
    jest
      .spyOn(service as unknown as { safelyScheduleClaraWebhook: () => Promise<void> }, "safelyScheduleClaraWebhook")
      .mockResolvedValue(undefined);

    await service.returnToAi("conv-1", "agent-1");

    const kinds = queue.add.mock.calls.filter(([name]) => name === "conversation-inactivity").map(([, data]) => data.kind);
    expect(kinds.sort()).toEqual(["close", "closing-warning", "reminder"]);
  });
});

describe("ConversationsService.transfer (offline target)", () => {
  it("notifies the target agent after a successful transfer", async () => {
    const initialConversation = {
      id: "conv-1",
      organizationId: "org-1",
      siteId: "site-1",
      assignedAgentId: "agent-1",
      assignedTeamId: "team-1",
      status: ConversationStatus.AGENT_ACTIVE,
      handlerType: HandlerType.HUMAN,
    };
    const transferredConversation = { ...initialConversation, assignedAgentId: "agent-2", assignedAt: new Date() };
    const prisma = {
      conversation: {
        findUnique: jest.fn().mockResolvedValueOnce(initialConversation).mockResolvedValueOnce(initialConversation).mockResolvedValue(transferredConversation),
        update: jest.fn().mockResolvedValue(transferredConversation),
        count: jest.fn().mockResolvedValue(0),
      },
      agentProfile: {
        findFirst: jest.fn().mockResolvedValue({ maxConcurrentChats: 5, availability: "ONLINE" }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockResolvedValue({}),
        upsert: jest.fn().mockResolvedValue({}),
      },
      conversationAssignment: { create: jest.fn().mockResolvedValue({}) },
      conversationParticipant: { create: jest.fn().mockResolvedValue({}) },
      user: { findUnique: jest.fn().mockResolvedValue({ name: "Agent Dua" }) },
      siteSettings: { findUnique: jest.fn().mockResolvedValue({ agentReplyTimeoutSeconds: 60 }) },
      $transaction: jest.fn().mockResolvedValue([]),
    };
    const notifications = { notifyAgent: jest.fn(), notifyTeam: jest.fn(), notifyOrganization: jest.fn() };
    const queue = { getJob: jest.fn().mockResolvedValue(null), add: jest.fn() };
    const service = new ConversationsService(
      prisma as never,
      { toConversation: jest.fn(), toTeam: jest.fn(), toAgent: jest.fn(), toSite: jest.fn() } as never,
      { record: jest.fn() } as never,
      { record: jest.fn() } as never,
      notifications as never,
      queue as never,
    );
    jest.spyOn(service, "logEvent").mockResolvedValue(undefined);
    jest.spyOn(service, "postMessage").mockResolvedValue({ message: { id: "system-1" } } as never);

    await service.transfer("conv-1", "agent-1", { toAgentId: "agent-2" });

    expect(notifications.notifyAgent).toHaveBeenCalledWith(
      "agent-2",
      "AGENT_TRANSFER",
      "Chat ditransfer kepada Anda",
      "Ada percakapan baru hasil transfer yang perlu Anda tangani.",
      { conversationId: "conv-1", siteId: "site-1", transferredByAgentId: "agent-1" },
    );
  });

  it("rejects a transfer to an OFFLINE agent before reserving a slot", async () => {
    const prisma = {
      conversation: {
        findUnique: jest.fn().mockResolvedValue({
          id: "conv-1",
          organizationId: "org-1",
          assignedAgentId: "agent-1",
          status: "AGENT_ACTIVE",
          handlerType: "HUMAN",
        }),
      },
      agentProfile: {
        findFirst: jest.fn().mockResolvedValue({ maxConcurrentChats: 5, availability: "OFFLINE" }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        update: jest.fn().mockResolvedValue({}),
      },
    };
    const service = new ConversationsService(
      prisma as never,
      { toConversation: jest.fn(), toTeam: jest.fn(), toAgent: jest.fn(), toSite: jest.fn() } as never,
      { record: jest.fn() } as never,
      { record: jest.fn() } as never,
      { notifyAgent: jest.fn(), notifyTeam: jest.fn(), notifyOrganization: jest.fn() } as never,
      { getJob: jest.fn(), add: jest.fn() } as never,
    );
    jest.spyOn(service, "logEvent").mockResolvedValue(undefined);

    await expect(service.transfer("conv-1", "agent-1", { toAgentId: "agent-2" })).rejects.toThrow("offline");
    // The concurrency-slot reservation must not have run.
    expect(prisma.agentProfile.updateMany).not.toHaveBeenCalled();
  });

  it("rejects a transfer on a CLOSED conversation before touching the target agent", async () => {
    const prisma = {
      conversation: {
        findUnique: jest.fn().mockResolvedValue({
          id: "conv-1",
          organizationId: "org-1",
          assignedAgentId: "agent-1",
          status: "CLOSED",
          handlerType: "HUMAN",
        }),
      },
      agentProfile: { findFirst: jest.fn() },
    };
    const service = new ConversationsService(
      prisma as never,
      { toConversation: jest.fn(), toTeam: jest.fn(), toAgent: jest.fn(), toSite: jest.fn() } as never,
      { record: jest.fn() } as never,
      { record: jest.fn() } as never,
      { notifyAgent: jest.fn(), notifyTeam: jest.fn(), notifyOrganization: jest.fn() } as never,
      { getJob: jest.fn(), add: jest.fn() } as never,
    );
    jest.spyOn(service, "logEvent").mockResolvedValue(undefined);

    await expect(service.transfer("conv-1", "agent-1", { toAgentId: "agent-2" })).rejects.toThrow("ditutup");
    expect(prisma.agentProfile.findFirst).not.toHaveBeenCalled();
  });

  it("rejects a transfer where the target is the caller themselves", async () => {
    const prisma = {
      conversation: {
        findUnique: jest.fn().mockResolvedValue({
          id: "conv-1",
          organizationId: "org-1",
          assignedAgentId: "agent-1",
          status: "AGENT_ACTIVE",
          handlerType: "HUMAN",
        }),
      },
      agentProfile: { findFirst: jest.fn() },
    };
    const service = new ConversationsService(
      prisma as never,
      { toConversation: jest.fn(), toTeam: jest.fn(), toAgent: jest.fn(), toSite: jest.fn() } as never,
      { record: jest.fn() } as never,
      { record: jest.fn() } as never,
      { notifyAgent: jest.fn(), notifyTeam: jest.fn(), notifyOrganization: jest.fn() } as never,
      { getJob: jest.fn(), add: jest.fn() } as never,
    );
    jest.spyOn(service, "logEvent").mockResolvedValue(undefined);

    await expect(service.transfer("conv-1", "agent-1", { toAgentId: "agent-1" })).rejects.toThrow("diri sendiri");
    expect(prisma.agentProfile.findFirst).not.toHaveBeenCalled();
  });
});
