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

const NEVER_ASK_FOR_VOLUME = /(?:sebutkan|berapa)\s+jumlah\s+(?:lot|malam)|belum bisa menghitung/i;

export const UAT_GOLDEN_CASES: GoldenCase[] = [
  {
    id: "commission-gold-no-account",
    uat: "SC-029",
    question: "Berapa biaya transaksi / komisi per lot untuk emas (XAUUSD) dan forex?",
    evidence: [COMMISSION_NODE],
    mustMatch: [/1,5/, /15/, /PPN\s*11\s*%/i, /jenis\s+akun/i],
    mustNotMatch: [NEVER_ASK_FOR_VOLUME],
  },
  {
    id: "commission-prime",
    uat: "SC-029",
    question: "Komisi emas di Akun Prime berapa per lot?",
    evidence: [COMMISSION_NODE],
    mustMatch: [/1,5/, /PPN\s*11\s*%/i],
    mustNotMatch: [NEVER_ASK_FOR_VOLUME],
  },
  {
    id: "commission-regular",
    uat: "SC-029",
    question: "Kalau Akun Reguler Bilateral komisi emasnya berapa per lot?",
    evidence: [COMMISSION_NODE],
    mustMatch: [/\b15\b/],
    mustNotMatch: [NEVER_ASK_FOR_VOLUME],
  },
  {
    id: "commission-gold-and-forex",
    uat: "SC-029",
    question: "Komisi per lot emas dan forex itu berapa ya?",
    evidence: [COMMISSION_NODE],
    mustMatch: [/1,5/, /PPN\s*11\s*%/i],
    mustNotMatch: [NEVER_ASK_FOR_VOLUME],
  },
];
