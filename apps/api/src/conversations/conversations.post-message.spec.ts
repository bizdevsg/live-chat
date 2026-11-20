import { Prisma } from "@solidchat/database";
import { SenderType } from "@solidchat/shared";
import { ConversationsService } from "./conversations.service";

/** SC-021: re-sending the same clientMessageId must never create a second message. */
describe("ConversationsService.postMessage idempotency", () => {
  const stored = {
    id: "msg-1",
    conversationId: "conv-1",
    senderType: SenderType.VISITOR,
    senderId: null,
    content: "halo",
    clientMessageId: "cmid-1",
    attachments: [],
  };

  function createService(prismaMessage: Record<string, jest.Mock>) {
    const prisma = { message: prismaMessage, conversation: { update: jest.fn() } };
    const service = new ConversationsService(
      prisma as never,
      {} as never,
      { record: jest.fn() } as never,
      { record: jest.fn() } as never,
      {} as never,
      {} as never,
    );
    (service as unknown as { enrichSenderName: unknown }).enrichSenderName = async (m: unknown) => m;
    return { service, prisma };
  }

  const input = {
    conversationId: "conv-1",
    senderType: SenderType.VISITOR,
    content: "halo",
    clientMessageId: "cmid-1",
  };

  it("returns the existing message without creating a new one on a retry", async () => {
    const message = { findUnique: jest.fn().mockResolvedValue(stored), create: jest.fn() };
    const { service, prisma } = createService(message);

    const result = await service.postMessage(input);

    expect(result.created).toBe(false);
    expect(result.message).toMatchObject({ id: "msg-1" });
    expect(message.create).not.toHaveBeenCalled();
    expect(prisma.conversation.update).not.toHaveBeenCalled();
  });

  it("returns the winner when two concurrent sends race into the unique constraint", async () => {
    const conflict = new Prisma.PrismaClientKnownRequestError("Unique constraint failed", {
      code: "P2002",
      clientVersion: "test",
    });
    const message = {
      findUnique: jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce(stored),
      create: jest.fn().mockRejectedValue(conflict),
    };
    const { service } = createService(message);

    const result = await service.postMessage(input);

    expect(result.created).toBe(false);
    expect(result.message).toMatchObject({ id: "msg-1" });
    expect(message.create).toHaveBeenCalledTimes(1);
  });
});

describe("ConversationsService.postMessage input guard (socket path)", () => {
  function svc() {
    return new ConversationsService({ message: { findUnique: jest.fn() } } as never, {} as never, { record: jest.fn() } as never, { record: jest.fn() } as never, {} as never, {} as never);
  }
  it.each([[{}], ["   "], [123], [undefined]])("rejects non-string/blank visitor content %p", async (content) => {
    await expect(
      svc().postMessage({ conversationId: "c", senderType: SenderType.VISITOR, content: content as never }),
    ).rejects.toThrow("Pesan tidak boleh kosong.");
  });
});

describe("ConversationsService.postMessage keeps customer text intact (SC-019)", () => {
  it("stores '5 < 10 dan 10 > 5' verbatim and an escaped contentSanitized copy", async () => {
    const create = jest.fn().mockImplementation(async ({ data }) => ({ id: "m1", ...data, attachments: [] }));
    const prisma = {
      message: { findUnique: jest.fn().mockResolvedValue(null), create },
      conversation: { update: jest.fn().mockResolvedValue({ firstMessageAt: new Date() }) },
    };
    const service = new ConversationsService(prisma as never, { toConversation: jest.fn(), toSite: jest.fn(), toTeam: jest.fn(), toAgent: jest.fn() } as never, { record: jest.fn() } as never, { record: jest.fn() } as never, {} as never, {} as never);
    (service as unknown as { enrichSenderName: unknown }).enrichSenderName = async (m: unknown) => m;
    await service.postMessage({ conversationId: "c", senderType: SenderType.VISITOR, content: "5 < 10 dan 10 > 5" }).catch(() => undefined);
    const data = create.mock.calls[0]?.[0].data;
    expect(data.content).toBe("5 < 10 dan 10 > 5");
    expect(data.contentSanitized).toBe("5 &lt; 10 dan 10 &gt; 5");
  });
});
