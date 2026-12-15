import { Injectable } from "@nestjs/common";
import { AiIntent, HandoffReason, type ClassificationResult } from "@solidchat/shared";

// SUSPECTED_FRAUD only fires for a report of something that actually happened. General
// questions or worries ("resmi gak?", "takut penipuan", "bodong?", "scam ya?", "takut ditipu")
// stay with the AI. The words penipuan/scam/bodong/tipu alone are never enough; when in doubt, no handoff.
const FRAUD_REPORT_PATTERNS: RegExp[] = [
  // already scammed / lost money
  /\b(sudah|udah|telah|sempat|baru)\s+(ditipu|tertipu)\b/i,
  /\b(saya|aku|gue|gw|kami)\s+(ditipu|tertipu)\b/i,
  /\b(kena|korban)\s+(tipu|penipuan|scam)\b/i,
  /\b(uang|dana|duit)\b.{0,25}\b(sudah|udah|telah)\s+(hilang|raib|dibawa kabur|ditilep)\b/i,
  // asked to transfer to a personal account
  /\b(disuruh|diminta|suruh|minta)\b.{0,30}\b(transfer|setor|kirim)\b.{0,40}\b(rekening|rek)\b.{0,20}\b(pribadi|perorangan|personal)\b/i,
  /\b(rekening|rek)\s+(pribadi|perorangan)\b.{0,40}\b(disuruh|diminta)\b/i,
  // asked for password / PIN / OTP
  /\b(diminta|disuruh|dimintai|ada yang (minta|meminta)|mereka (minta|meminta))\b.{0,20}\b(password|kata sandi|pin|otp|kode (otp|verifikasi))\b/i,
  // fake account / app using the Solid Gold name
  /\b(akun|aplikasi|app|website|situs|web|link|nomor|wa|whatsapp|telegram|instagram|ig)\b.{0,30}\b(palsu|fake|tiruan|abal-abal)\b/i,
  /\b(palsu|fake)\b.{0,30}\b(solid ?gold|sgb)\b/i,
  /\bmengatasnamakan\b.{0,30}\b(solid ?gold|sgb)\b/i,
];

const RULES: Array<{ reason: HandoffReason; test: (message: string, classification: ClassificationResult) => boolean }> = [
  // Prompt-injection and sensitive-data (e.g. a pasted password) rules removed: neither should
  // force a handoff by itself. Injection gets a polite refusal in AiOrchestratorService, and a
  // message containing a password is answered by the AI (remind not to share it, suggest reset).
  { reason: HandoffReason.SUSPECTED_FRAUD, test: (m) => FRAUD_REPORT_PATTERNS.some((re) => re.test(m)) },
  { reason: HandoffReason.LEGAL_THREAT, test: (m) => /(polisi|somasi|tuntut|pengacara|lapor hukum)/i.test(m) },
  // Login / locked-account / forgot-password rules removed: the knowledge base has its own login
  // troubleshooting flow and the site prompt decides when to offer CS (see fix/handoff-evidence-first).
  { reason: HandoffReason.DEPOSIT_ISSUE, test: (m, c) => c.intent === AiIntent.DEPOSIT && /(belum masuk|gagal|bermasalah|pending)/i.test(m) },
  {
    reason: HandoffReason.WITHDRAWAL_ISSUE,
    // Narrowed to actual complaint phrasing (§bugfix: "berapa lama withdraw?" was
    // false-positiving on the bare "lama"/"pending" tokens and forcing an unwanted
    // handoff for a plain duration question the AI could answer from the knowledge base).
    test: (m, c) => c.intent === AiIntent.WITHDRAWAL && /(belum (masuk|cair|diproses)|gagal|bermasalah|kok lama|sudah.*lama)/i.test(m),
  },
  { reason: HandoffReason.TRANSACTION_DISPUTE, test: (m) => /(selisih dana|transaksi (salah|tidak sesuai)|dispute)/i.test(m) },
  { reason: HandoffReason.PERSONAL_DATA_CHANGE, test: (m) => /(ubah (data|nomor|email) (pribadi|akun)|ganti (nomor hp|email))/i.test(m) },
  { reason: HandoffReason.DOCUMENT_VERIFICATION, test: (m) => /(verifikasi (dokumen|ktp|npwp)|upload ktp)/i.test(m) },
  { reason: HandoffReason.BUY_SELL_REQUEST, test: (m) => /(saya (mau|ingin) (beli|jual|buy|sell)|order (buy|sell))/i.test(m) },
  { reason: HandoffReason.PERSONAL_TRADING_DECISION, test: (m) => /(sebaiknya saya (beli|jual)|rekomendasi (buy|sell) untuk saya)/i.test(m) },
  { reason: HandoffReason.SECURITY_RISK, test: (m) => /(akun saya diretas|kena hack|transaksi tidak saya lakukan)/i.test(m) },
  {
    reason: HandoffReason.ANGRY_CUSTOMER,
    test: (_m, c) => c.sentiment === "ANGRY",
  },
  {
    reason: HandoffReason.SERIOUS_COMPLAINT,
    test: (_m, c) => c.intent === AiIntent.COMPLAINT && c.sentiment === "NEGATIVE",
  },
];

/**
 * Deterministic handoff-trigger matcher for the topics that must always escalate (§18).
 * Runs in addition to (not instead of) the AI's own confidence threshold.
 */
@Injectable()
export class HandoffEvaluatorService {
  evaluate(message: string, classification: ClassificationResult): HandoffReason | null {
    const matched = RULES.find((rule) => rule.test(message, classification));
    return matched?.reason ?? null;
  }
}
