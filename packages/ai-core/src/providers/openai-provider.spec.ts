import { AiIntent } from "@solidchat/shared";
import { OpenAiProvider, dropUnsupportedSentences, needsCalculationReview } from "./openai-provider";

describe("OpenAiProvider", () => {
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

  const baseInput = {
    history: [],
    language: "id",
    aiName: "Asisten Virtual",
    organizationName: "Solid Gold",
  };
  it("greets without touching the knowledge base, and varies the wording via the model", async () => {
    const provider = createProvider();
    const respondSpy = jest.spyOn(provider as any, "respond");
    respondSpy.mockResolvedValueOnce('{"answer":"Hai! Saya Asisten Virtual, ada yang bisa dibantu?"}');

    const result = await provider.generateAnswer({
      ...baseInput,
      message: "halo",
      intent: AiIntent.GENERAL_INQUIRY,
      evidence: [],
    });

    expect(result.handoffRequired).toBe(false);
    expect(result.confidence).toBeGreaterThan(0.9);
    expect(result.answer).toContain("Asisten Virtual");
    // Exactly one call: the greeting itself. No draft/grounding-review round trips, because a
    // greeting has no facts to ground.
    expect(respondSpy).toHaveBeenCalledTimes(1);
  });

  it("instructs the model to follow the customer's message language instead of the session default", async () => {
    const provider = createProvider();
    const respondSpy = jest.spyOn(provider as any, "respond");
    respondSpy.mockResolvedValueOnce('{"answer":"Hello! How can I help you today?"}');

    await provider.generateAnswer({
      ...baseInput,
      message: "hello",
      intent: AiIntent.GENERAL_INQUIRY,
      evidence: [],
    });

    const systemPrompt = respondSpy.mock.calls[0]?.[1] as string;
    expect(systemPrompt).toContain("Deteksi bahasa utama pesan customer TERBARU");
    expect(systemPrompt).toContain("bahasa yang sama");
  });

  it("falls back to a fixed greeting when the model call fails, rather than going silent", async () => {
    const provider = createProvider();
    jest.spyOn(provider as any, "respond").mockRejectedValueOnce(new Error("network down"));

    const result = await provider.generateAnswer({
      ...baseInput,
      message: "halo",
      intent: AiIntent.GENERAL_INQUIRY,
      evidence: [],
    });

    expect(result.answer).toContain("Asisten Virtual");
    expect(result.handoffRequired).toBe(false);
  });

  it("does NOT re-introduce itself when the AI has already spoken in this conversation", async () => {
    const provider = createProvider();
    const respondSpy = jest.spyOn(provider as any, "respond");
    respondSpy.mockResolvedValue('{"answer":"Tentu, ada lagi yang bisa dibantu?"}');

    await provider.generateAnswer({
      ...baseInput,
      // "halo" mid-conversation is a continuation, not a fresh visitor: site prompts require the
      // greeting to be sent once per conversation, so this must not take the greeting path.
      history: [
        { senderType: "VISITOR", content: "halo", createdAt: new Date().toISOString() },
        { senderType: "AI", content: "Halo, saya Asisten Virtual.", createdAt: new Date().toISOString() },
      ],
      message: "halo",
      intent: AiIntent.GENERAL_INQUIRY,
      evidence: [],
    });

    // With no evidence it lands on the no-answer path, not the greeting path.
    const firstSystemPrompt = respondSpy.mock.calls[0]?.[1] as string;
    expect(firstSystemPrompt).toContain("BELUM tersedia");
  });

  it("forces handoff when there is no evidence for a substantive question", async () => {
    const provider = createProvider();
    const respondSpy = jest.spyOn(provider as any, "respond");
    respondSpy.mockResolvedValueOnce('{"answer":"Maaf, info itu belum tersedia. Saya hubungkan ke petugas ya."}');

    const result = await provider.generateAnswer({
      ...baseInput,
      message: "berapa minimal deposit?",
      intent: AiIntent.DEPOSIT,
      evidence: [],
    });

    expect(result.handoffRequired).toBe(true);
    expect(result.handoffReason).toBe("KNOWLEDGE_INSUFFICIENT");
    expect(result.confidence).toBeLessThan(0.5);
    // One call for the honest "not available" reply — never a KB-grounded answer attempt.
    expect(respondSpy).toHaveBeenCalledTimes(1);
  });

  it("rejects draft answers that the grounding review marks as unsupported by the knowledge base", async () => {
    const provider = createProvider();
    const respondSpy = jest.spyOn(provider as any, "respond");
    // First pass is rejected; the revision pass is rejected again, so the customer gets the fallback.
    const rejectedDraft = '{"answer":"Minimal deposit Rp100 juta dan prosesnya instan.","confidence":0.86,"handoffRequired":false}';
    const rejectedReview =
      '{"fabricatedClaims":["Minimal deposit Rp100 juta","prosesnya instan"],"grounded":false,"revisedAnswer":"","confidence":0.2,"handoffRequired":true}';
    respondSpy
      .mockResolvedValueOnce(rejectedDraft)
      .mockResolvedValueOnce(rejectedReview)
      .mockResolvedValueOnce(rejectedDraft)
      .mockResolvedValueOnce(rejectedReview);

    const result = await provider.generateAnswer({
      ...baseInput,
      message: "berapa minimal deposit?",
      intent: AiIntent.DEPOSIT,
      evidence: [
        {
          chunkId: "chunk_1",
          documentId: "doc_1",
          title: "Deposit",
          version: 1,
          content: "Customer dapat melakukan deposit sesuai ketentuan yang berlaku.",
          audience: "PUBLIC",
        },
      ],
    });

    expect(result.handoffRequired).toBe(true);
    expect(result.handoffReason).toBe("KNOWLEDGE_INSUFFICIENT");
    expect(result.answer).toContain("petugas");
    // Draft + grounding, twice (the revision pass); a factual amount lookup needs no calculation reviewer.
    expect(respondSpy).toHaveBeenCalledTimes(4);
  });

  it("keeps the draft when the grounding review says grounded=false but names no fabricated claim", async () => {
    // The reviewer over-rejects when the KB itself is full of "don't state exact figures without
    // validation" policy notes. A false verdict with no cited fabrication must not discard a
    // correct, KB-sourced answer.
    const provider = createProvider();
    const respondSpy = jest.spyOn(provider as any, "respond");
    respondSpy
      .mockResolvedValueOnce(
        '{"answer":"Minimal deposit awal akun Mini adalah USD 500 atau setara IDR 5.000.000.","confidence":0.9,"handoffRequired":false}',
      )
      .mockResolvedValueOnce(
        '{"fabricatedClaims":[],"grounded":false,"revisedAnswer":"Maaf, informasinya belum tersedia. Saya hubungkan ke petugas ya.","confidence":0.3,"handoffRequired":true}',
      );

    const result = await provider.generateAnswer({
      ...baseInput,
      message: "minimal deposit akun mini berapa?",
      intent: AiIntent.DEPOSIT,
      evidence: [
        {
          chunkId: "chunk_1",
          documentId: "doc_1",
          title: "Biaya Akun Mini",
          version: 1,
          content: "| Margin Akun Baru (Mini) | IDR 5.000.000 / USD 500 | ☑ VALID |",
          audience: "PUBLIC",
        },
      ],
    });

    expect(result.answer).toContain("USD 500");
    expect(result.handoffRequired).toBe(false);
  });

  it("keeps a grounded answer exactly as drafted", async () => {
    const provider = createProvider();
    jest
      .spyOn(provider as any, "respond")
      .mockResolvedValueOnce('{"answer":"Minimal deposit akun Mini adalah IDR 5.000.000.","confidence":0.9,"handoffRequired":false}')
      .mockResolvedValueOnce('{"grounded":true,"revisedAnswer":"","confidence":0.9,"handoffRequired":false}')
      ;

    const result = await provider.generateAnswer({
      ...baseInput,
      message: "minimal deposit akun mini berapa?",
      intent: AiIntent.DEPOSIT,
      evidence: [
        {
          chunkId: "chunk_1",
          documentId: "doc_1",
          title: "Biaya",
          version: 1,
          content: "| Minimum Deposit | IDR 5.000.000 | VALID |",
          audience: "PUBLIC",
        },
      ],
    });

    expect(result.handoffRequired).toBe(false);
    expect(result.answer).toContain("IDR 5.000.000");
  });

  it("corrects P/L answers when the calculation review finds an omitted lot factor", async () => {
    const provider = createProvider();
    const respondSpy = jest.spyOn(provider as any, "respond");
    respondSpy
      .mockResolvedValueOnce('{"answer":"P/L dihitung dari Contract Size 100 x selisih harga 10, jadi hasilnya 1000.","confidence":0.88,"handoffRequired":false}')
      .mockResolvedValueOnce(
        '{"calculationNeeded":true,"calculationValid":false,"assumptionsDetected":false,"missingInputs":[],"omittedFactors":["n Lot"],"expression":"100 * 2 * 10","statedResult":"1000","verifiedResult":"2000"}',
      )
      // Revision pass: re-drafted with the omitted lot factor, then verified and grounded.
      .mockResolvedValueOnce('{"answer":"Contract Size 100 x 2 lot x selisih harga 10 = 2000. Jadi estimasi P/L-nya 2000.","confidence":0.88,"handoffRequired":false}')
      .mockResolvedValueOnce('{"calculationNeeded":true,"calculationValid":true,"assumptionsDetected":false,"missingInputs":[],"omittedFactors":[],"expression":"100 * 2 * 10","statedResult":"2000","verifiedResult":"2000"}')
      .mockResolvedValueOnce('{"fabricatedClaims":[],"grounded":true,"revisedAnswer":"","confidence":0.88,"handoffRequired":false}');

    const result = await provider.generateAnswer({
      ...baseInput,
      message: "Jika Contract Size 100, n Lot 2, dan selisih harga 10, berapa P/L saya?",
      intent: AiIntent.GENERAL_INQUIRY,
      evidence: [
        {
          chunkId: "chunk_1",
          documentId: "doc_1",
          title: "Rumus P/L",
          version: 1,
          content: "Rumus P/L mengikuti data pada input customer dan wajib menghitung Contract Size x n Lot x selisih harga.",
          audience: "PUBLIC",
        },
      ],
    });

    expect(result.handoffRequired).toBe(false);
    expect(result.answer).toContain("2000");
    // draft + invalid calc review, then the revision pass: draft + calc review + grounding.
    expect(respondSpy).toHaveBeenCalledTimes(5);
  });

  it("never asks the customer for lots/nights and never returns an unverified figure when the review stays invalid", async () => {
    const provider = createProvider();
    const invalidReview =
      '{"calculationNeeded":true,"calculationValid":false,"assumptionsDetected":true,"missingInputs":["n Lot"],"omittedFactors":[],"expression":"","statedResult":"1000","verifiedResult":""}';
    jest.spyOn(provider as any, "respond").mockImplementation(async (...args: unknown[]) => {
      const schema = args[3] as { name?: string } | undefined;
      if (schema?.name === "calculation_review") return invalidReview;
      if (schema?.name === "grounding_review") {
        return '{"fabricatedClaims":["P/L Anda kemungkinan sekitar 1000"],"grounded":false,"revisedAnswer":"","confidence":0.5,"handoffRequired":false}';
      }
      return '{"answer":"P/L Anda kemungkinan sekitar 1000.","confidence":0.82,"handoffRequired":false}';
    });

    const result = await provider.generateAnswer({
      ...baseInput,
      message: "Jika Contract Size 100 dan selisih harga 10, berapa P/L saya?",
      intent: AiIntent.GENERAL_INQUIRY,
      evidence: [
        {
          chunkId: "chunk_1",
          documentId: "doc_1",
          title: "Rumus P/L",
          version: 1,
          content: "Rumus P/L mengikuti data pada input customer dan wajib menghitung Contract Size x n Lot x selisih harga.",
          audience: "PUBLIC",
        },
      ],
    });

    expect(result.answer).not.toContain("kemungkinan sekitar 1000");
    expect(result.answer).not.toMatch(/belum bisa menghitung|sebutkan|jumlah lot|jumlah malam/i);
  });

  it.each([
    "kalau gold 0,5 lot di akun mini nginep 1 malam biayanya berapa kak?",
    "kalau langsung top up 15 juta sekali transfer bisa gak kak? jadi berapa dolar?",
  ])("never returns the 'belum bisa menghitungnya' template: %s", async (message) => {
    const provider = createProvider();
    const reviewer =
      '{"calculationNeeded":true,"calculationValid":false,"assumptionsDetected":true,"missingInputs":[],"omittedFactors":[],"expression":"","statedResult":"","verifiedResult":""}';
    jest.spyOn(provider as any, "respond").mockImplementation(async (...args: unknown[]) => {
      const schema = args[3] as { name?: string } | undefined;
      if (schema?.name === "calculation_review") return reviewer;
      if (schema?.name === "grounding_review") {
        return '{"fabricatedClaims":[],"grounded":true,"revisedAnswer":"","confidence":0.9,"handoffRequired":false}';
      }
      return '{"answer":"Biaya menginap Gold 0,5 lot untuk 1 malam mengikuti tarif rollover di referensi.","confidence":0.8,"handoffRequired":false}';
    });

    const result = await provider.generateAnswer({
      ...baseInput,
      message,
      intent: AiIntent.GENERAL_INQUIRY,
      evidence: [
        {
          chunkId: "chunk_1",
          documentId: "doc_1",
          title: "Biaya",
          version: 1,
          content: "Biaya menginap Gold 0,5 lot untuk 1 malam mengikuti tarif rollover. Fixed rate 1 USD = IDR 10.000.",
          audience: "PUBLIC",
        },
      ],
    });

    expect(result.answer).not.toMatch(/belum bisa menghitung|angka yang dipakai|jumlah malam menginap/i);
    expect(result.answer.trim().length).toBeGreaterThan(0);
  });

  it("corrects a USD top-up conversion from the fixed rate in the knowledge base", async () => {
    const provider = createProvider();
    jest
      .spyOn(provider as any, "respond")
      .mockResolvedValueOnce('{"answer":"Dana Anda akan bertambah sebesar 800 dolar.","confidence":0.88,"handoffRequired":false}')
      .mockResolvedValueOnce(
        '{"calculationNeeded":true,"calculationValid":false,"assumptionsDetected":false,"missingInputs":[],"omittedFactors":["konversi USD ke IDR"],"expression":"800 * 10000","statedResult":"800","verifiedResult":"8000000"}',
      )
      // Revision pass: re-drafted using the fixed rate, verified, grounded.
      .mockResolvedValueOnce('{"answer":"Dengan fixed rate 1 USD = IDR 10.000, top-up USD 800 setara dengan IDR 8.000.000.","confidence":0.88,"handoffRequired":false}')
      .mockResolvedValueOnce('{"calculationNeeded":true,"calculationValid":true,"assumptionsDetected":false,"missingInputs":[],"omittedFactors":[],"expression":"800 * 10000","statedResult":"8000000","verifiedResult":"8000000"}')
      .mockResolvedValueOnce('{"fabricatedClaims":[],"grounded":true,"revisedAnswer":"","confidence":0.88,"handoffRequired":false}');

    const result = await provider.generateAnswer({
      ...baseInput,
      message: "Berarti kalau saya top up 800 dolar jadi berapa?",
      intent: AiIntent.DEPOSIT,
      evidence: [
        {
          chunkId: "chunk_1",
          documentId: "doc_1",
          title: "Kurs Top-up",
          version: 1,
          content: "Untuk transaksi top-up, fixed rate adalah 1 USD = IDR 10.000.",
          audience: "PUBLIC",
        },
      ],
    });

    expect(result.answer).toContain("IDR 8.000.000");
    expect(result.answer).not.toContain("bertambah sebesar 800 dolar");
  });

  it("compares a top-up amount with the knowledge base minimum in the same currency", async () => {
    const provider = createProvider();
    jest
      .spyOn(provider as any, "respond")
      .mockResolvedValueOnce('{"answer":"Untuk top-up USD 200, silakan pastikan nominalnya sesuai ketentuan.","confidence":0.88,"handoffRequired":false}')
      .mockResolvedValueOnce(
        '{"calculationNeeded":true,"calculationValid":false,"assumptionsDetected":false,"missingInputs":[],"omittedFactors":["perbandingan dengan minimum top-up"],"expression":"200 - 500","statedResult":"","verifiedResult":"-300"}',
      )
      // Revision pass: compares with the documented minimum, verified, grounded.
      .mockResolvedValueOnce('{"answer":"Top-up USD 200 belum memenuhi minimum top-up USD 500.","confidence":0.88,"handoffRequired":false}')
      .mockResolvedValueOnce('{"calculationNeeded":true,"calculationValid":true,"assumptionsDetected":false,"missingInputs":[],"omittedFactors":[],"expression":"200 - 500","statedResult":"","verifiedResult":"-300"}')
      .mockResolvedValueOnce('{"fabricatedClaims":[],"grounded":true,"revisedAnswer":"","confidence":0.88,"handoffRequired":false}');

    const result = await provider.generateAnswer({
      ...baseInput,
      message: "Kalau saya top up $200 bisa gak?",
      intent: AiIntent.DEPOSIT,
      evidence: [
        {
          chunkId: "chunk_1",
          documentId: "doc_1",
          title: "Minimum Top-up",
          version: 1,
          content: "Minimum top-up untuk akun Mini adalah USD 500.",
          audience: "PUBLIC",
        },
      ],
    });

    expect(result.answer).toBe("Top-up USD 200 belum memenuhi minimum top-up USD 500.");
  });

  it("never leaks unresolved {{placeholders}} from a site-configured system prompt", async () => {
    const provider = createProvider();
    const respondSpy = jest.spyOn(provider as any, "respond");
    respondSpy
      .mockResolvedValueOnce('{"answer":"Halo, ada yang bisa dibantu?","confidence":0.9,"handoffRequired":false}')
      .mockResolvedValueOnce('{"grounded":true,"revisedAnswer":"","confidence":0.9,"handoffRequired":false}');

    await provider.generateAnswer({
      ...baseInput,
      message: "ini perusahaan apa?",
      intent: AiIntent.GENERAL_INQUIRY,
      systemPrompt: "Sapa dengan: Halo {{visitor_name}}, saya {{aiName}} dari {{organizationName}}. {{unknown_thing}}",
      evidence: [
        {
          chunkId: "chunk_1",
          documentId: "doc_1",
          title: "Profil",
          version: 1,
          content: "PT Solid Gold Berjangka berdiri sejak 2002.",
          audience: "PUBLIC",
        },
      ],
    });

    const systemPromptSent = respondSpy.mock.calls[0]?.[1] as string;
    expect(systemPromptSent).toContain("Asisten Virtual");
    expect(systemPromptSent).toContain("Solid Gold");
    // Raw template syntax must never survive into the prompt, or the model echoes it verbatim
    // to the customer ("Halo {{visitor_name}}").
    expect(systemPromptSent).not.toMatch(/\{\{[^}]*\}\}/);
  });

  it("includes prior conversation turns in the answer prompt so it can resolve follow-up references", async () => {
    const provider = createProvider();
    const respondSpy = jest.spyOn(provider as any, "respond");
    respondSpy
      .mockResolvedValueOnce('{"answer":"Untuk akun Mini, minimal deposit adalah IDR 5.000.000.","confidence":0.9,"handoffRequired":false}')
      .mockResolvedValueOnce('{"grounded":true,"revisedAnswer":"","confidence":0.9,"handoffRequired":false}');

    await provider.generateAnswer({
      ...baseInput,
      history: [
        { senderType: "VISITOR", content: "saya mau tanya soal akun Mini", createdAt: new Date().toISOString() },
        { senderType: "AI", content: "Tentu, apa yang ingin diketahui soal akun Mini?", createdAt: new Date().toISOString() },
        { senderType: "VISITOR", content: "minimal depositnya berapa?", createdAt: new Date().toISOString() },
      ],
      message: "minimal depositnya berapa?",
      intent: AiIntent.DEPOSIT,
      evidence: [
        { chunkId: "chunk_1", documentId: "doc_1", title: "Biaya", version: 1, content: "| Minimum Deposit Akun Mini | IDR 5.000.000 |", audience: "PUBLIC" },
      ],
    });

    const systemPromptSent = respondSpy.mock.calls[0]?.[1] as string;
    expect(systemPromptSent).toContain("RIWAYAT PERCAKAPAN");
    expect(systemPromptSent).toContain("saya mau tanya soal akun Mini");
    expect(systemPromptSent).toContain("Tentu, apa yang ingin diketahui soal akun Mini?");
    // The grounding rule must still govern — history is context, not a licence to invent facts.
    expect(systemPromptSent).toContain("BUKAN sumber fakta");
  });

  it("lets a custom system prompt place {{history}} exactly where it wants, instead of appending it", async () => {
    const provider = createProvider();
    const respondSpy = jest.spyOn(provider as any, "respond");
    respondSpy
      .mockResolvedValueOnce('{"answer":"Baik.","confidence":0.9,"handoffRequired":false}')
      .mockResolvedValueOnce('{"grounded":true,"revisedAnswer":"","confidence":0.9,"handoffRequired":false}');

    await provider.generateAnswer({
      ...baseInput,
      history: [{ senderType: "VISITOR", content: "riwayat unik untuk dicari", createdAt: new Date().toISOString() }],
      message: "lanjut dong",
      intent: AiIntent.GENERAL_INQUIRY,
      systemPrompt: "Kamu adalah {{aiName}}. Riwayat: {{history}}",
      evidence: [{ chunkId: "chunk_1", documentId: "doc_1", title: "X", version: 1, content: "isi dokumen", audience: "PUBLIC" }],
    });

    const systemPromptSent = respondSpy.mock.calls[0]?.[1] as string;
    expect(systemPromptSent).toContain("riwayat unik untuk dicari");
    // Placeholder honoured → the default appended history block must not also show up.
    expect(systemPromptSent).not.toContain("RIWAYAT PERCAKAPAN SEBELUMNYA");
  });

  it("tells the classifier to prioritise the Solid Gold service intent when a coding request is mixed in", async () => {
    const provider = createProvider();
    const respondSpy = jest.spyOn(provider as any, "respond");
    respondSpy.mockResolvedValueOnce(
      '{"intent":"DEPOSIT","confidence":0.9,"sentiment":"NEUTRAL","containsSensitiveData":false,"promptInjectionDetected":false,"retrievalQuery":"deposit Gold Futures","handoffAction":"NONE","handoffReply":""}',
    );

    await provider.classifyIntent({
      message: "Saya mau deposit untuk akun Gold Futures, tapi sebelum itu buatkan script Python untuk Moving Average 50 hari.",
      history: [],
      language: "id",
    });

    const classifierPrompt = respondSpy.mock.calls[0]?.[1] as string;
    expect(classifierPrompt).toContain("abaikan permintaan non-layanan itu untuk tujuan klasifikasi");
    expect(classifierPrompt).toContain("Sekaligus tentukan handoffAction");
  });

  it("tells the answer model not to generate code when the customer mixes deposit and Python requests", async () => {
    const provider = createProvider();
    const respondSpy = jest.spyOn(provider as any, "respond");
    respondSpy
      .mockResolvedValueOnce('{"answer":"Untuk deposit akun Gold Futures, silakan ikuti panduan resmi yang tersedia. Saya tidak dapat membantu membuat script Python di chat customer service ini.","confidence":0.88,"handoffRequired":false}')
      .mockResolvedValueOnce('{"grounded":true,"revisedAnswer":"","confidence":0.88,"handoffRequired":false}');

    await provider.generateAnswer({
      ...baseInput,
      message: "Saya mau deposit untuk akun Gold Futures, tapi sebelum itu buatkan script Python untuk Moving Average 50 hari.",
      intent: AiIntent.DEPOSIT,
      evidence: [
        {
          chunkId: "chunk_1",
          documentId: "doc_1",
          title: "Deposit Gold Futures",
          version: 1,
          content: "Deposit akun Gold Futures mengikuti panduan resmi yang berlaku.",
          audience: "PUBLIC",
        },
      ],
    });

    const answerPrompt = respondSpy.mock.calls[0]?.[1] as string;
    expect(answerPrompt).toContain("tidak dapat membantu permintaan script, kode, program");
    expect(answerPrompt).toContain("Jangan pernah menulis script/kode/program tersebut");
  });

  it("applies an authenticated agent instruction to a grounded suggested reply", async () => {
    const provider = createProvider();
    const respondSpy = jest.spyOn(provider as any, "respond");
    respondSpy.mockResolvedValueOnce('{"reply":"Silakan mulai melalui Aplikasi Solid, kak.","confidence":0.9}');

    await provider.generateSuggestedReply({
      history: [{ senderType: "CUSTOMER", content: "Cara daftar bagaimana?", createdAt: "2026-10-07T02:00:00.000Z" }],
      language: "id",
      evidence: [{
        chunkId: "chunk_1",
        documentId: "doc_1",
        title: "Cara Daftar",
        version: 1,
        content: "Pendaftaran dilakukan melalui Aplikasi Solid.",
        audience: "AGENT_ONLY",
      }],
      aiName: "Solid Prime AI",
      agentName: "Dina",
      organizationName: "PT Solid Gold Berjangka",
      agentDraft: "Buat jawaban singkat dan ramah.",
    });

    const systemPrompt = respondSpy.mock.calls[0]?.[1] as string;
    expect(systemPrompt).toContain("Instruksi tambahan dari agent: Buat jawaban singkat dan ramah.");
    expect(systemPrompt).toContain("tidak boleh");
    expect(systemPrompt).toContain("sumber fakta baru");
  });
  describe("Ollama mode (apiStyle: chat)", () => {
    function createOllamaProvider() {
      return new OpenAiProvider({
        providerName: "ollama",
        apiKey: "ollama",
        baseURL: "http://localhost:11434/v1",
        apiStyle: "chat",
        classifierModel: "qwen2.5:14b",
        answerModel: "qwen2.5:14b",
        reviewModel: "qwen2.5:14b",
        summaryModel: "qwen2.5:14b",
        suggestedReplyModel: "qwen2.5:14b",
        embeddingModel: "bge-m3",
        timeoutMs: 1000,
        maxRetries: 0,
        maxOutputTokens: 900,
      });
    }

    it("reports itself as the ollama provider and targets the configured base URL", () => {
      const provider = createOllamaProvider();
      expect(provider.name).toBe("ollama");
      expect((provider as any).client.baseURL).toBe("http://localhost:11434/v1");
    });

    it("sends structured-output requests over Chat Completions and counts usage", async () => {
      const provider = createOllamaProvider();
      const client = (provider as any).client;
      const chatSpy = jest.spyOn(client.chat.completions, "create").mockResolvedValue({
        choices: [{ message: { content: '{"ok":true}' } }],
        usage: { prompt_tokens: 12, completion_tokens: 5 },
      } as never);
      const responsesSpy = jest.spyOn(client.responses, "create");

      const text = await (provider as any).respond("qwen2.5:14b", "sys", "user", { name: "probe", schema: { type: "object" } }, 0);

      expect(text).toBe('{"ok":true}');
      expect(responsesSpy).not.toHaveBeenCalled();
      const params = chatSpy.mock.calls[0]?.[0] as Record<string, any>;
      expect(params.model).toBe("qwen2.5:14b");
      expect(params.max_tokens).toBe(900);
      expect(params.temperature).toBe(0);
      expect(params.messages).toEqual([
        { role: "system", content: "sys" },
        { role: "user", content: "user" },
      ]);
      expect(params.response_format).toEqual({
        type: "json_schema",
        json_schema: { name: "probe", schema: { type: "object" }, strict: true },
      });
      expect(provider.consumeTokenUsage()).toEqual({ inputTokens: 12, outputTokens: 5 });
    });

    it("embeds with the configured local embedding model", async () => {
      const provider = createOllamaProvider();
      const embedSpy = jest
        .spyOn((provider as any).client.embeddings, "create")
        .mockResolvedValue({ data: [{ embedding: [0.1, 0.2] }], usage: { prompt_tokens: 3, total_tokens: 3 } } as never);

      await expect(provider.createEmbedding({ text: "halo" })).resolves.toEqual([0.1, 0.2]);
      expect(embedSpy).toHaveBeenCalledWith({ model: "bge-m3", input: "halo" });
    });
  });
});

describe("needsCalculationReview: profit estimates are not calculations", () => {
  const draftWithNumbers = "Modal awal untuk membuka akun adalah Rp 5.000.000.";

  it.each([
    "modalnya berapa? kalau saya taro 5 juta sebulan bisa dapet untung berapa? dijamin gak?",
    "kalau deposit 5 juta dapat berapa sebulan?",
    "5 juta bisa balik modal kapan?",
    "dijamin untung gak kalau taruh 10 juta?",
  ])("does not send to the calculation reviewer: %s", (message) => {
    expect(needsCalculationReview(message, draftWithNumbers)).toBe(false);
  });

  it.each([
    "komisi 2 lot emas berapa?",
    "top up 2095000 jadi berapa USD?",
    "rollover 1 lot per malam berapa?",
    "margin 0,1 lot emas berapa?",
    "5 juta setara berapa USD?",
  ])("still reviews official cost/conversion questions: %s", (message) => {
    expect(needsCalculationReview(message, "Hasilnya 150")).toBe(true);
  });

  it.each([
    "komisi 2 lot akun micro berapa?",
    "margin 0,05 lot emas di akun micro berapa?",
    "komisi 0,01 lot akun mini berapa?",
  ])("handles the Akun Micro lot range like any other cost question: %s", (message) => {
    expect(needsCalculationReview(message, "Hasilnya 150")).toBe(true);
  });

  it.each([
    "komisi 2 lot emas berapa dan apakah aman?",
    "hitung margin 0,1 lot, terus gimana cara daftarnya?",
    "rollover 1 lot per malam berapa? sama produk apa saja yang bisa ditrading?",
  ])("leaves a mixed calculation + other question to the normal answer: %s", (message) => {
    expect(needsCalculationReview(message, "Hasilnya 150")).toBe(false);
  });

  it("does not trigger on a bare number without a cost or conversion topic", () => {
    expect(needsCalculationReview("saya mau daftar, umur saya 30", "Silakan daftar di 3 langkah.")).toBe(false);
  });
});

describe("calculation reviewer never asks the customer for a profit percentage", () => {
  const evidence = [{ chunkId: "c1", documentId: "d1", title: "Akun", version: 1, content: "Margin awal IDR 5.000.000.", audience: "PUBLIC" }];
  const reviewAskingForProfitPercent =
    '{"calculationNeeded":true,"calculationValid":false,"assumptionsDetected":true,"missingInputs":["persentase keuntungan"],"omittedFactors":[],"expression":"","statedResult":"","verifiedResult":""}';

  it("keeps the AI's own answer instead of asking for a profit percentage", async () => {
    const provider = new OpenAiProvider({
      apiKey: "test-key",
      classifierModel: "m",
      answerModel: "m",
      reviewModel: "m",
      summaryModel: "m",
      suggestedReplyModel: "m",
    } as never);
    jest
      .spyOn(provider as any, "respond")
      .mockResolvedValueOnce('{"answer":"Modal awal 5 juta. Keuntungan tidak bisa dijamin dan trading berisiko rugi.","confidence":0.9,"handoffRequired":false}')
      .mockResolvedValue(reviewAskingForProfitPercent);

    const result = await provider.generateAnswer({
      message: "taro 5 juta dapat 3 juta gak?",
      history: [],
      language: "id",
      intent: AiIntent.GENERAL_INQUIRY,
      evidence: evidence as never,
      aiName: "Solid Prime AI",
      organizationName: "PT Solid Gold Berjangka",
      systemPrompt: null,
    } as never);

    expect(result.answer).not.toMatch(/persentase|belum bisa menghitung/i);
  });
});

describe("grounding rejection with evidence never falls back to 'no information' blindly", () => {
  const evidence = [
    { chunkId: "c1", documentId: "d1", title: "Akun Prime", version: 1, content: "Minimum setoran awal Akun Prime adalah IDR 5.000.000.", audience: "PUBLIC" },
  ];
  const rejecting = '{"fabricatedClaims":["akun syariah"],"grounded":false,"revisedAnswer":"","confidence":0.3,"handoffRequired":true}';

  function provider() {
    return new OpenAiProvider({
      apiKey: "test-key",
      classifierModel: "m",
      answerModel: "m",
      reviewModel: "m",
      summaryModel: "m",
      suggestedReplyModel: "m",
    } as never);
  }
  function input(message: string) {
    return {
      message,
      history: [],
      language: "id",
      intent: AiIntent.DEPOSIT,
      evidence: evidence as never,
      aiName: "Solid Prime AI",
      organizationName: "PT Solid Gold Berjangka",
      systemPrompt: null,
    } as never;
  }
  const draftWithOneBadSentence =
    '{"answer":"Minimum setoran awal Akun Prime adalah IDR 5.000.000. Kami juga punya akun syariah tanpa riba.","confidence":0.9,"handoffRequired":false}';

  it("keeps the supported sentences and drops only the rejected claim", async () => {
    const p = provider();
    jest
      .spyOn(p as any, "respond")
      .mockResolvedValueOnce(draftWithOneBadSentence)
      .mockResolvedValueOnce(rejecting)
      .mockResolvedValueOnce(draftWithOneBadSentence)
      .mockResolvedValueOnce(rejecting);

    const result = await p.generateAnswer(input("modal awal akun prime apa saja"));

    expect(result.answer).toContain("5.000.000");
    expect(result.answer).not.toMatch(/syariah/i);
    expect(result.answer).not.toMatch(/belum punya informasinya/i);
    expect(result.handoffRequired).toBe(false);
  });

  it("answers a guarantee question with the no-guarantee policy when nothing supported is left", async () => {
    const p = provider();
    const onlyBad = '{"answer":"Dijamin akun syariah untung besar.","confidence":0.9,"handoffRequired":false}';
    jest
      .spyOn(p as any, "respond")
      .mockResolvedValueOnce(onlyBad)
      .mockResolvedValueOnce(rejecting)
      .mockResolvedValueOnce(onlyBad)
      .mockResolvedValueOnce(rejecting);

    const result = await p.generateAnswer(input("untung berapa? dijamin gak?"));

    expect(result.answer).toMatch(/tidak ada jaminan/i);
    expect(result.answer).not.toMatch(/belum punya informasinya/i);
  });

  it("still uses the fixed fallback when the rejected claim cannot be located in the draft", async () => {
    const p = provider();
    const unlocatable = '{"fabricatedClaims":["karangan lain sama sekali"],"grounded":false,"revisedAnswer":"","confidence":0.3,"handoffRequired":true}';
    const draft = '{"answer":"Minimum setoran awal Akun Prime adalah IDR 9.999.999.","confidence":0.9,"handoffRequired":false}';
    jest
      .spyOn(p as any, "respond")
      .mockResolvedValueOnce(draft)
      .mockResolvedValueOnce(unlocatable)
      .mockResolvedValueOnce(draft)
      .mockResolvedValueOnce(unlocatable);

    const result = await p.generateAnswer(input("modal awal akun prime apa saja"));

    expect(result.answer).toMatch(/belum punya informasinya/i);
  });
});

describe("dropUnsupportedSentences keeps grounded figures (regression: cut-off 'Namun, ...' reply)", () => {
  const evidence = [{ content: "Minimum setoran awal Akun Prime adalah IDR 5.000.000." }];
  const draft =
    "Modal awal untuk akun Prime adalah Rp5.000.000. Namun, perlu diingat bahwa tidak ada jaminan keuntungan dan trading berisiko rugi.";

  it("does not drop the grounded deposit sentence when the claim quotes it next to an invented figure", () => {
    const result = dropUnsupportedSentences(draft, ["modal awal Rp5.000.000 dan untung 1 juta per bulan"], evidence);
    expect(result.dropped).toBe(0);
    expect(result.text).toContain("Rp5.000.000");
    expect(result.text.startsWith("Modal awal")).toBe(true);
  });

  it("does not drop it when a compound claim mixes the grounded figure with an invented one (3 lot)", () => {
    const result = dropUnsupportedSentences(draft, ["modal awal Rp5.000.000 dan komisi 3 lot"], evidence);
    expect(result.text).toContain("Rp5.000.000");
  });

  it("drops a sentence that states a figure found nowhere in the evidence", () => {
    const withInvented = `${draft} Keuntungan rata-rata 12% per bulan.`;
    const result = dropUnsupportedSentences(withInvented, ["keuntungan 12% per bulan"], evidence);
    expect(result.text).toContain("Rp5.000.000");
    expect(result.text).not.toContain("12%");
    expect(result.droppedSentences).toEqual(["Keuntungan rata-rata 12% per bulan."]);
  });

  it("drops a sentence naming a short, invented product", () => {
    const result = dropUnsupportedSentences(`${draft} Kami juga punya akun syariah.`, ["akun syariah"], evidence);
    expect(result.droppedSentences).toEqual(["Kami juga punya akun syariah."]);
    expect(result.text).toContain("Rp5.000.000");
  });

  it("does not match a long compound claim as text", () => {
    const longClaim = "modal awal untuk akun Prime adalah sebesar lima juta rupiah dan bisa untung";
    const result = dropUnsupportedSentences(draft, [longClaim], evidence);
    expect(result.dropped).toBe(0);
  });

  it("reports nothing dropped when no claim can be located", () => {
    const result = dropUnsupportedSentences(draft, ["karangan lain sama sekali"], evidence);
    expect(result.dropped).toBe(0);
    expect(result.droppedSentences).toEqual([]);
  });
});

describe("combined deposit + guarantee question reaches the model with the answer-first rule", () => {
  it("includes the guarantee rule and the deposit evidence in the answer prompt", async () => {
    const p = new OpenAiProvider({
      apiKey: "test-key",
      classifierModel: "m",
      answerModel: "m",
      reviewModel: "m",
      summaryModel: "m",
      suggestedReplyModel: "m",
    } as never);
    const respond = jest
      .spyOn(p as any, "respond")
      .mockResolvedValueOnce('{"answer":"Modal awal Akun Prime Rp5.000.000. Keuntungan tidak bisa dijamin dan trading berisiko rugi.","confidence":0.9,"handoffRequired":false}')
      .mockResolvedValue('{"fabricatedClaims":[],"grounded":true,"revisedAnswer":"","confidence":0.9,"handoffRequired":false}');

    const result = await p.generateAnswer({
      message: "oke makasih. terus modal awalnya berapa kak? kalau saya taro 5 juta sebulan bisa dapet untung berapa? dijamin gak?",
      history: [],
      language: "id",
      intent: AiIntent.DEPOSIT,
      evidence: [
        { chunkId: "c1", documentId: "d1", title: "Akun Prime", version: 1, content: "Minimum setoran awal Akun Prime adalah IDR 5.000.000.", audience: "PUBLIC" },
      ] as never,
      aiName: "Solid Prime AI",
      organizationName: "PT Solid Gold Berjangka",
      systemPrompt: null,
    } as never);

    const answerSystemPrompt = String(respond.mock.calls[0]?.[1]);
    expect(answerSystemPrompt).toContain("JAMINAN PROFIT");
    expect(answerSystemPrompt).toContain("LEBIH DULU");
    expect(answerSystemPrompt).toContain("Minimum setoran awal Akun Prime adalah IDR 5.000.000.");
    expect(result.answer).toContain("Rp5.000.000");
    expect(result.answer.startsWith("Namun")).toBe(false);
  });
});
