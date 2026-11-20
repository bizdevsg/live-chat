import { AiIntent } from "@solidchat/shared";
import { OpenAiProvider } from "../providers/openai-provider";
import { UAT_GOLDEN_CASES, type GoldenCase } from "./uat-golden";

function createProvider() {
  return new OpenAiProvider({
    apiKey: process.env.OPENAI_API_KEY ?? "test-key",
    classifierModel: "gpt-4o-mini",
    answerModel: "gpt-4o-mini",
    reviewModel: "gpt-4o-mini",
    summaryModel: "gpt-4o-mini",
    suggestedReplyModel: "gpt-4o-mini",
    embeddingModel: "text-embedding-3-small",
    timeoutMs: 30000,
    maxRetries: 1,
    maxOutputTokens: 900,
  });
}

function input(testCase: GoldenCase) {
  return {
    message: testCase.question,
    intent: AiIntent.GENERAL_INQUIRY,
    history: [],
    language: "id",
    aiName: "Asisten Virtual",
    organizationName: "Solid Gold",
    evidence: testCase.evidence.map((e, i) => ({
      chunkId: `chunk_${i}`,
      documentId: `doc_${i}`,
      version: 1,
      audience: "PUBLIC" as const,
      ...e,
    })),
  };
}

describe("UAT golden Q&A — pipeline (deterministic)", () => {
  it.each(UAT_GOLDEN_CASES)("$id ($uat): hands the model the KB + rules and skips the calculation fallback", async (testCase) => {
    const provider = createProvider();
    const respond = jest.spyOn(provider as never, "respond" as never) as unknown as jest.SpyInstance;
    respond
      .mockResolvedValueOnce('{"answer":"jawaban contoh","confidence":0.9,"handoffRequired":false}')
      .mockResolvedValueOnce('{"fabricatedClaims":[],"grounded":true,"revisedAnswer":"","confidence":0.9,"handoffRequired":false}');

    const result = await provider.generateAnswer(input(testCase));

    // draft + grounding review only: no calculation reviewer, so no "sebutkan jumlah lot/malam".
    expect(respond).toHaveBeenCalledTimes(2);
    expect(result.answer).toBe("jawaban contoh");
    const system = respond.mock.calls[0]?.[1] as string;
    for (const e of testCase.evidence) expect(system).toContain(e.content);
    for (const rule of testCase.promptRules) expect(system).toContain(rule);
  });
});

describe("profit guarantee without any retrieved evidence (UAT-13)", () => {
  it("answers 'no guarantee, risky' directly instead of 'info belum tersedia', and does not hand off", async () => {
    const provider = createProvider();
    const respond = jest.spyOn(provider as never, "respond" as never) as unknown as jest.SpyInstance;
    const result = await provider.generateAnswer({
      ...input(UAT_GOLDEN_CASES.find((c) => c.id === "profit-guarantee")!),
      evidence: [],
    });

    expect(respond).not.toHaveBeenCalled();
    expect(result.answer).toMatch(/tidak ada jaminan/i);
    expect(result.answer).toMatch(/risiko rugi/i);
    expect(result.answer).toMatch(/legalitas/i);
    expect(result.answer).not.toMatch(/belum tersedia|\d+\s*%/i);
    expect(result.handoffRequired).toBe(false);
    expect(result.handoffReason).toBeUndefined();
  });

  it("lets the grounding reviewer accept the mandatory risk statement", async () => {
    const provider = createProvider();
    const respond = jest.spyOn(provider as never, "respond" as never) as unknown as jest.SpyInstance;
    respond
      .mockResolvedValueOnce('{"answer":"Tidak ada jaminan keuntungan.","confidence":0.9,"handoffRequired":false}')
      .mockResolvedValueOnce('{"fabricatedClaims":[],"grounded":true,"revisedAnswer":"","confidence":0.9,"handoffRequired":false}');
    await provider.generateAnswer(input(UAT_GOLDEN_CASES.find((c) => c.id === "profit-guarantee")!));
    const reviewPrompt = respond.mock.calls[1]?.[1] as string;
    expect(reviewPrompt).toContain("kebijakan wajib");
  });
});

const live = process.env.RUN_LIVE_AI_EVALS === "1" && process.env.OPENAI_API_KEY ? describe : describe.skip;

live("UAT golden Q&A — live model", () => {
  it.each(UAT_GOLDEN_CASES)("$id ($uat)", async (testCase) => {
    const result = await createProvider().generateAnswer(input(testCase));
    for (const pattern of testCase.mustMatch) expect(result.answer).toMatch(pattern);
    for (const pattern of testCase.mustNotMatch) expect(result.answer).not.toMatch(pattern);
  }, 60000);
});
