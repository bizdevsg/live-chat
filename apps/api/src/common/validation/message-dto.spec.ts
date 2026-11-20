import { ValidationPipe, BadRequestException } from "@nestjs/common";
import { AGENT_MESSAGE_MAX, CUSTOMER_MESSAGE_MAX } from "@solidchat/shared";
import { SendAgentMessageDto, InternalNoteDto, SendAgentImageDto } from "../../agent/dto/agent.dto";
import { SendWidgetImageDto, SendWidgetMessageDto } from "../../widget/dto/widget.dto";
import { GLOBAL_VALIDATION_PIPE_OPTIONS } from "./validation-options";

const pipe = new ValidationPipe(GLOBAL_VALIDATION_PIPE_OPTIONS);
const run = (metatype: new () => object, value: unknown) => pipe.transform(value, { type: "body", metatype });
const UUID = "3f2504e0-4f89-41d3-9a0c-0305e82c3301";

describe("SendWidgetMessageDto (SC-006 / SC-065)", () => {
  it("accepts a normal message and trims it", async () => {
    await expect(run(SendWidgetMessageDto, { content: "  halo  ", clientMessageId: UUID })).resolves.toMatchObject({ content: "halo" });
  });
  it.each([
    ["whitespace-only content", { content: "   " }],
    ["empty content", { content: "" }],
    ["object content", { content: {} }],
    ["array content", { content: ["a"] }],
    ["numeric content", { content: 123 }],
    ["numeric clientMessageId", { content: "halo", clientMessageId: 123 }],
    ["non-UUID clientMessageId", { content: "halo", clientMessageId: "abc" }],
    ["content one character over CUSTOMER_MESSAGE_MAX", { content: "a".repeat(CUSTOMER_MESSAGE_MAX + 1) }],
  ])("rejects %s with 400", async (_name, body) => {
    await expect(run(SendWidgetMessageDto, body)).rejects.toBeInstanceOf(BadRequestException);
  });
  it("accepts exactly CUSTOMER_MESSAGE_MAX characters (512) — the same limit the widget enforces", async () => {
    expect(CUSTOMER_MESSAGE_MAX).toBe(512);
    await expect(run(SendWidgetMessageDto, { content: "a".repeat(CUSTOMER_MESSAGE_MAX) })).resolves.toBeDefined();
  });
  it("lets an image upload carry an empty caption", async () => {
    await expect(run(SendWidgetImageDto, { content: "" })).resolves.toBeDefined();
    await expect(run(SendWidgetImageDto, {})).resolves.toBeDefined();
  });
});

describe("agent message DTOs", () => {
  it("applies the same rules to agent replies", async () => {
    await expect(run(SendAgentMessageDto, { content: "  ok " })).resolves.toMatchObject({ content: "ok" });
    for (const body of [{ content: "   " }, { content: {} }, { content: "ok", clientMessageId: 123 }, { content: "a".repeat(AGENT_MESSAGE_MAX + 1) }]) {
      await expect(run(SendAgentMessageDto, body)).rejects.toBeInstanceOf(BadRequestException);
    }
  });
  it("accepts exactly AGENT_MESSAGE_MAX characters, the dashboard limit", async () => {
    await expect(run(SendAgentMessageDto, { content: "a".repeat(AGENT_MESSAGE_MAX) })).resolves.toBeDefined();
  });
  it("rejects blank internal notes", async () => {
    await expect(run(InternalNoteDto, { content: "  " })).rejects.toBeInstanceOf(BadRequestException);
    await expect(run(InternalNoteDto, { content: {} })).rejects.toBeInstanceOf(BadRequestException);
    await expect(run(InternalNoteDto, { content: "catatan" })).resolves.toBeDefined();
  });
  it("allows an empty caption on agent uploads", async () => {
    await expect(run(SendAgentImageDto, { content: "" })).resolves.toBeDefined();
  });
});
