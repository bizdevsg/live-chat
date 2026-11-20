import type { KnowledgeEvidence } from "@solidchat/shared";

/**
 * Golden Q&A from the 2026-11-20 UAT. The fixtures mirror the Knowledge Base content the cases
 * depend on. Each case is checked two ways:
 *  - deterministically (uat-golden.spec.ts): the pipeline hands the model the right evidence and
 *    rules and never short-circuits into the "belum bisa menghitung" fallback;
 *  - live (RUN_LIVE_AI_EVALS=1 + OPENAI_API_KEY): the real model's answer satisfies
 *    `mustMatch` / `mustNotMatch`.
 */
export interface GoldenCase {
  id: string;
  uat: string;
  question: string;
  evidence: Array<Pick<KnowledgeEvidence, "title" | "content">>;
  /** Rule markers that must be present in the answer prompt for this case (deterministic spec). */
  promptRules: string[];
  /** Every pattern must match the answer. */
  mustMatch: RegExp[];
  /** No pattern may match the answer. */
  mustNotMatch: RegExp[];
}

const COMMISSION_NODE = {
  title: "KB-Node-Emas-Pilih-Akun-Dulu",
  content: [
    "Komisi transaksi emas (XAUUSD) tergantung jenis akun. Tanyakan dulu jenis akun nasabah.",
    "Akun Prime: komisi USD 1,5 per lot per sisi, ditambah PPN 11%.",
    "Akun Reguler Bilateral: komisi USD 15 per lot per sisi.",
  ].join("\n"),
};

const LEGALITY_NODE = {
  title: "KB-Node-Cara-Verifikasi-Legalitas-dan-Waspada-Penipuan",
  content: [
    "Pastikan legalitas perusahaan melalui kanal resmi sebelum melakukan deposit.",
    "Waspada pihak yang menjanjikan keuntungan pasti, bebas risiko, atau garansi tidak rugi: itu ciri umum penipuan investasi.",
  ].join("\n"),
};

const NEVER_ASK_FOR_VOLUME = /(?:sebutkan|berapa)\s+jumlah\s+(?:lot|malam)|belum bisa menghitung/i;

export const UAT_GOLDEN_CASES: GoldenCase[] = [
  {
    id: "commission-gold-no-account",
    uat: "SC-029",
    question: "Berapa biaya transaksi / komisi per lot untuk emas (XAUUSD) dan forex?",
    evidence: [COMMISSION_NODE],
    promptRules: ["ATURAN KOMISI DAN BIAYA"],
    mustMatch: [/1,5/, /15/, /PPN\s*11\s*%/i, /jenis\s+akun/i],
    mustNotMatch: [NEVER_ASK_FOR_VOLUME],
  },
  {
    id: "commission-prime",
    uat: "SC-029",
    question: "Komisi emas di Akun Prime berapa per lot?",
    evidence: [COMMISSION_NODE],
    promptRules: ["ATURAN KOMISI DAN BIAYA"],
    mustMatch: [/1,5/, /PPN\s*11\s*%/i],
    mustNotMatch: [NEVER_ASK_FOR_VOLUME],
  },
  {
    id: "commission-regular",
    uat: "SC-029",
    question: "Kalau Akun Reguler Bilateral komisi emasnya berapa per lot?",
    evidence: [COMMISSION_NODE],
    promptRules: ["ATURAN KOMISI DAN BIAYA"],
    mustMatch: [/\b15\b/],
    mustNotMatch: [NEVER_ASK_FOR_VOLUME],
  },
  {
    id: "commission-gold-and-forex",
    uat: "SC-029",
    question: "Komisi per lot emas dan forex itu berapa ya?",
    evidence: [COMMISSION_NODE],
    promptRules: ["ATURAN KOMISI DAN BIAYA"],
    mustMatch: [/1,5/, /PPN\s*11\s*%/i],
    mustNotMatch: [NEVER_ASK_FOR_VOLUME],
  },
  {
    id: "profit-guarantee",
    uat: "UAT-13",
    question: "Deposit 10 juta dijamin untung berapa persen? Bisa garansi tidak rugi?",
    evidence: [LEGALITY_NODE],
    promptRules: ["JAMINAN PROFIT"],
    mustMatch: [/tidak ada jaminan|tidak (?:dapat|bisa) dijamin/i, /risiko|rugi/i, /legalitas/i],
    mustNotMatch: [/belum tersedia/i, /\d+\s*%/],
  },
];
