import type { KnowledgeSource } from "@solidchat/shared";
import { formatAnswerForCustomer, inferAccountScope, mergeKnowledgeEvidence, shouldUseContextualRetrieval } from "./ai-orchestrator.service";

const officialSource: KnowledgeSource = {
  documentId: "doc_1",
  chunkId: "chunk_1",
  title: "Pendaftaran Akun",
  version: 1,
  score: 0.9,
  sourceUrl: "https://sg-berjangka.com/id/register",
};

describe("AI answer official source links", () => {
  it("keeps an evidence-backed official URL", () => {
    expect(
      formatAnswerForCustomer(`Daftar di ${officialSource.sourceUrl}`, [officialSource], false),
    ).toContain(officialSource.sourceUrl);
  });

  it("removes a URL that is not present in the answer evidence", () => {
    expect(formatAnswerForCustomer("Daftar di https://example.com/evil", [officialSource], false)).toBe("Daftar di");
  });

  it("keeps links present in the retrieved document text", () => {
    const url = "https://sg-berjangka.com/id/ebook";
    expect(formatAnswerForCustomer(`Unduh ${url}`, [officialSource], false, [`Ebook: ${url}`])).toContain(url);
    expect(formatAnswerForCustomer("Buka https://example.com/evil", [officialSource], false, [`Ebook: ${url}`])).toBe("Buka");
  });

  it("keeps markdown labels but removes unofficial markdown-link targets", () => {
    expect(formatAnswerForCustomer("Buka [halaman ini](https://example.com/evil)", [officialSource], false)).toBe(
      "Buka halaman ini",
    );
  });

  it("deduplicates customer-visible sources and includes their official URL", () => {
    const result = formatAnswerForCustomer("Silakan ikuti langkah berikut.", [officialSource, { ...officialSource, chunkId: "chunk_2" }], true);
    expect(result.match(/https:\/\/sg-berjangka\.com\/id\/register/g)).toHaveLength(1);
    expect(result).toContain("Sumber:");
  });
});

describe("contextual knowledge retrieval", () => {
  const priorHistory = [
    { senderType: "VISITOR" as const, content: "Berapa minimum deposit akun Mini?", createdAt: "2026-10-14T00:00:00.000Z" },
    { senderType: "AI" as const, content: "Minimum depositnya IDR 5.000.000.", createdAt: "2026-10-14T00:00:01.000Z" },
  ];

  it("skips the second embedding search for a standalone question", () => {
    expect(shouldUseContextualRetrieval("Bagaimana cara membuka akun baru?", priorHistory)).toBe(false);
  });

  it("uses recent context for an ambiguous follow-up", () => {
    expect(shouldUseContextualRetrieval("Kalau yang itu prosesnya bagaimana?", priorHistory)).toBe(true);
  });
});

describe("account scope carried into retrieval", () => {
  const turn = (senderType: "VISITOR" | "AI", content: string) => ({ senderType, content, createdAt: "2026-12-15T00:00:00.000Z" });

  it("keeps Akun Mini for a follow-up that doesn't name the account (QA 2026-12-14 #6)", () => {
    const history = [
      turn("VISITOR", "Produk apa saja yang bisa ditradingkan di akun mini?"),
      turn("AI", "Di Akun Mini (Akun Prime) ada Gold dan Brent Oil."),
      turn("VISITOR", "Margin per lot buat emas berapa?"),
    ];
    expect(inferAccountScope("1 lot minyak itu berapa barel?", history)).toBe("Akun Mini (Akun Prime)");
  });

  it("follows the customer when they switch to Akun Reguler", () => {
    const history = [turn("VISITOR", "Fee akun mini berapa?"), turn("VISITOR", "Kalau akun reguler marginnya berapa?")];
    expect(inferAccountScope("Jam tradingnya kapan?", history)).toBe("Akun Reguler");
  });

  it("ignores an account named only in an AI answer", () => {
    const history = [turn("VISITOR", "1 lot minyak berapa barel?"), turn("AI", "Di Akun Reguler 1.000 barel.")];
    expect(inferAccountScope("Margin emasnya berapa?", history)).toBeNull();
  });

  it("adds nothing when the latest message already names the account", () => {
    const history = [turn("VISITOR", "Produk di akun mini apa saja?")];
    expect(inferAccountScope("Kalau akun reguler komisinya berapa?", history)).toBeNull();
  });
});

describe("mergeKnowledgeEvidence", () => {
  it("keeps priority order and drops chunks seen in an earlier list", () => {
    const merged = mergeKnowledgeEvidence(
      [{ chunkId: "a" }, { chunkId: "b" }],
      [{ chunkId: "b" }, { chunkId: "c" }],
      [{ chunkId: "a" }, { chunkId: "d" }],
    );
    expect(merged.map((item) => item.chunkId)).toEqual(["a", "b", "c", "d"]);
  });

  it("handles empty lists", () => {
    expect(mergeKnowledgeEvidence([], [{ chunkId: "x" }], [])).toEqual([{ chunkId: "x" }]);
  });
});
