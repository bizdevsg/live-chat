import { ConversationStatus, HandlerType, SenderType } from "@solidchat/shared";
import { ConversationsService } from "./conversations.service";
import { AuditLogService } from "../common/audit/audit-log.service";
import { runWithRequestContext } from "../common/audit/request-context";

/** SC-060: every agent-driven transition and message leaves an audit record. */
describe("ConversationsService audit trail", () => {
  const humanConv = {
    id: "conv-1",
    organizationId: "org-1",
    siteId: "site-1",
    assignedAgentId: "agent-1",
    assignedTeamId: "team-1",
    status: ConversationStatus.AGENT_ACTIVE,
    handlerType: HandlerType.HUMAN,
  };
  const aiConv = { ...humanConv, assignedAgentId: null, status: ConversationStatus.AI_ACTIVE, handlerType: HandlerType.AI };

  function setup(initial: Record<string, unknown>) {
    const record = jest.fn().mockResolvedValue(undefined);
    const prisma = {
      conversation: {
        update: jest.fn().mockImplementation(async ({ data }) => ({ ...initial, ...data })),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        count: jest.fn().mockResolvedValue(0),
      },
      agentProfile: {
        update: jest.fn().mockResolvedValue({}),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        upsert: jest.fn().mockResolvedValue({}),
        findUnique: jest.fn().mockResolvedValue({ maxConcurrentChats: 5 }),
        findFirst: jest.fn().mockResolvedValue({ maxConcurrentChats: 5, availability: "ONLINE" }),
      },
    };
    const service = new ConversationsService(
      prisma as never,
      { toConversation: jest.fn(), toTeam: jest.fn(), toAgent: jest.fn(), toSite: jest.fn() } as never,
      { record } as never,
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
    const current = { value: initial };
    jest.spyOn(service as never, "getConversationOrThrow" as never).mockImplementation((async () => current.value) as never);
    jest.spyOn(service, "assignToAgent").mockImplementation((async (_id: string, agentId: string) => {
      current.value = { ...current.value, assignedAgentId: agentId, status: ConversationStatus.AGENT_ACTIVE, handlerType: HandlerType.HUMAN };
      return current.value;
    }) as never);
    return { service, record, prisma, current };
  }

  const actions = (record: jest.Mock) => record.mock.calls.map(([entry]) => entry.action);

  it("records every takeover, including a second takeover after return-to-AI", async () => {
    const { service, record, current } = setup(aiConv);
    await service.takeover("conv-1", "agent-1");
    await service.returnToAi("conv-1", "agent-1");
    current.value = { ...aiConv };
    await service.takeover("conv-1", "agent-1");

    expect(actions(record)).toEqual(["conversation.takeover", "conversation.return_to_ai", "conversation.takeover"]);
    expect(record.mock.calls[0]?.[0]).toMatchObject({
      organizationId: "org-1",
      actorType: "USER",
      actorId: "agent-1",
      resourceType: "conversation",
      resourceId: "conv-1",
      beforeData: { handlerType: HandlerType.AI },
      afterData: { handlerType: HandlerType.HUMAN, assignedAgentId: "agent-1" },
    });
  });

  it("records resolve, reopen and transfer", async () => {
    const { service, record, current } = setup(humanConv);
    await service.resolve("conv-1", "agent-1");
    current.value = { ...humanConv, status: ConversationStatus.RESOLVED };
    await service.reopen("conv-1", "agent-1");
    current.value = { ...humanConv };
    await service.transfer("conv-1", "agent-1", { toAgentId: "agent-2" });

    expect(actions(record)).toEqual(["conversation.resolve", "conversation.reopen", "conversation.transfer"]);
    expect(record.mock.calls[2]?.[0].afterData).toMatchObject({ target: { toAgentId: "agent-2" } });
  });

  it("records accept", async () => {
    const { service, record } = setup({ ...aiConv, status: ConversationStatus.QUEUED, handlerType: HandlerType.NONE });
    await service.accept("conv-1", "agent-1");
    expect(actions(record)).toEqual(["conversation.accept"]);
  });

  it("does not let a failing audit write break the action", async () => {
    const { service, record } = setup(humanConv);
    record.mockRejectedValue(new Error("db down"));
    await expect(service.resolve("conv-1", "agent-1")).resolves.toBeDefined();
  });

  it("records agent messages (metadata only) and internal notes", async () => {
    const { service, record, prisma } = setup(humanConv);
    (prisma as unknown as { message: unknown }).message = {
      findUnique: jest.fn().mockResolvedValue(null),
      create: jest.fn().mockImplementation(async ({ data }) => ({ id: `m-${data.messageType}`, ...data, attachments: [] })),
    };
    prisma.conversation.update.mockResolvedValue({ ...humanConv, firstMessageAt: new Date(), firstResponseAt: new Date() });
    (service as unknown as { enrichSenderName: unknown }).enrichSenderName = async (m: unknown) => m;
    jest.spyOn(service as never, "assertAgentCanReply" as never).mockReturnValue(undefined as never);

    await service.postMessage({ conversationId: "conv-1", senderType: SenderType.AGENT, senderId: "agent-1", content: "halo kak" });
    await service.addInternalNote("conv-1", "agent-1", "catatan rahasia");

    expect(actions(record)).toEqual(["conversation.agent_message_send", "conversation.internal_note_add"]);
    const serialized = JSON.stringify(record.mock.calls);
    expect(serialized).not.toContain("halo kak");
    expect(serialized).not.toContain("catatan rahasia");
    expect(record.mock.calls[0]?.[0].afterData).toMatchObject({ length: 8 });
  });
});

describe("AuditLogService request context", () => {
  function make() {
    const create = jest.fn().mockResolvedValue({});
    return { service: new AuditLogService({ auditLog: { create } } as never), create };
  }
  const entry = { actorType: "USER" as const, action: "x", resourceType: "conversation" };

  it("fills ipAddress, userAgent and requestId from the current request", async () => {
    const { service, create } = make();
    await runWithRequestContext({ ipAddress: "203.0.113.9", userAgent: "UA/1", requestId: "req_1" }, () => service.record(entry));
    expect(create.mock.calls[0]?.[0].data).toMatchObject({ ipAddress: "203.0.113.9", userAgent: "UA/1", requestId: "req_1" });
  });

  it("lets explicit values win and falls back to null with no context", async () => {
    const { service, create } = make();
    await runWithRequestContext({ ipAddress: "1.1.1.1" }, () => service.record({ ...entry, ipAddress: "2.2.2.2" }));
    expect(create.mock.calls[0]?.[0].data.ipAddress).toBe("2.2.2.2");
    await service.record(entry);
    expect(create.mock.calls[1]?.[0].data).toMatchObject({ ipAddress: null, userAgent: null, requestId: null });
  });
});
