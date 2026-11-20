import { AiIntent } from "@solidchat/shared";
import { OpenAiProvider } from "./providers/openai-provider";
import { MockAiProvider } from "./providers/mock-provider";
import { normalizeAiVoice, VOICE_PROMPT_RULE } from "./voice";

describe("normalizeAiVoice (UAT-14)", () => {
  it("rewrites 'aku' to 'saya' and keeps capitalisation", () => {
    expect(normalizeAiVoice("Aku hubungkan ke petugas ya, kak. Nanti aku bantu.")).toBe("Saya hubungkan ke petugas ya, kak. Nanti saya bantu.");
  });
  it("does not touch words that merely contain 'aku'", () => {
    expect(normalizeAiVoice("Akun Prime dan akuntansi tidak berubah")).toBe("Akun Prime dan akuntansi tidak berubah");
  });
  it("leaves English and already-uniform text alone", () => {
    expect(normalizeAiVoice("I can help you, kak.")).toBe("I can help you, kak.");
    expect(normalizeAiVoice("Saya bantu ya, kak.")).toBe("Saya bantu ya, kak.");
  });
});

describe("single voice in generated answers (UAT-14)", () => {
  function createProvider() {
    return new OpenAiProvider({
      apiKey: "test-key",
      classifierModel: "gpt-4o-mini",
      answerModel: "gpt-4o-mini",
      reviewModel: "gpt-4o-mini",
      summaryModel: "gpt-4o-mini",
      suggestedReplyModel: "gpt-4o-mini",
      embeddingModel: "text-embedding-3-small",
      timeoutMs: 1000,
      maxRetries: 0,
      maxOutputTokens: 900,
    });
  }
  const base = { history: [], language: "id", aiName: "Asisten Virtual", organizationName: "Solid Gold", intent: AiIntent.GENERAL_INQUIRY };

  it("puts the voice rule in the answer prompt and normalises a drifting model reply", async () => {
    const provider = createProvider();
    const respond = jest.spyOn(provider as never, "respond" as never) as unknown as jest.SpyInstance;
    respond
      .mockResolvedValueOnce('{"answer":"Minimal deposit Rp5.000.000, kak. Aku bantu jelaskan ya.","confidence":0.9,"handoffRequired":false}')
      .mockResolvedValueOnce('{"fabricatedClaims":[],"grounded":true,"revisedAnswer":"","confidence":0.9,"handoffRequired":false}');

    const result = await provider.generateAnswer({
      ...base,
      message: "minimal deposit berapa?",
      evidence: [{ chunkId: "c1", documentId: "d1", title: "Deposit", version: 1, content: "Minimum deposit Rp5.000.000", audience: "PUBLIC" }],
    });

    expect(respond.mock.calls[0]?.[1]).toContain(VOICE_PROMPT_RULE);
    expect(result.answer).toBe("Minimal deposit Rp5.000.000, kak. Saya bantu jelaskan ya.");
  });

  it("uses 'saya' in the fixed no-answer fallback", async () => {
    const provider = createProvider();
    jest.spyOn(provider as never, "respond" as never).mockRejectedValue(new Error("down") as never);
    const result = await provider.generateAnswer({ ...base, message: "apa itu produk xyz?", evidence: [] });
    expect(result.answer).toMatch(/\bsaya\b/);
    expect(result.answer).not.toMatch(/\baku\b/i);
  });

  it("has no 'aku' in the mock provider's fixed replies either", async () => {
    const result = await new MockAiProvider().generateAnswer({ ...base, message: "apa itu produk xyz?", evidence: [] });
    expect(result.answer).not.toMatch(/\baku\b/i);
  });
});
