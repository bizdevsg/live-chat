/**
 * Detection and fixed wording for "can you guarantee profit / no loss?" questions (UAT item 13).
 *
 * "Deposit 10 juta dijamin untung berapa persen? Bisa garansi tidak rugi?" used to match none of the
 * old patterns (`jaminan profit | pasti untung | garansi profit`), so with no matching evidence the AI
 * answered "informasi belum tersedia". This is a policy question, not a knowledge lookup: the answer
 * is always "no guarantee, trading is risky", and the KB only supplies the pointer on how to verify
 * legitimacy.
 */

const PROMISE_WORD = String.raw`(?:dijamin\w*|jaminan|menjamin|garansi|digaransi|guarantee[d]?)`;
const OUTCOME_WORD = String.raw`(?:untung|keuntungan|profit|cuan|laba|rugi|kerugian|loss|minus|balik\s+modal|return)`;

// "<promise> ... <outcome>" or "<outcome> ... <promise>" within a short span. A "?" does not end
// the span: in a combined question ("... untung berapa? dijamin gak?") the outcome and the promise
// sit in neighbouring questions. "." and "!" still end it.
const PROMISE_THEN_OUTCOME = new RegExp(String.raw`\b${PROMISE_WORD}\b[^.!\n]{0,40}\b${OUTCOME_WORD}\b`, "i");
const OUTCOME_THEN_PROMISE = new RegExp(String.raw`\b${OUTCOME_WORD}\b[^.!\n]{0,40}\b${PROMISE_WORD}\b`, "i");

// Phrases that are a guarantee ask on their own.
const STANDALONE =
  /\b(?:garansi|jaminan)\s+(?:uang|modal|dana)\s+(?:kembali|aman)\b|\bbebas\s+rugi\b|\banti\s+rugi\b|\bpasti\s+(?:untung|profit|cuan|balik\s+modal)\b|\b(?:untung|profit|cuan)\s+pasti\b/i;

export function asksForProfitGuarantee(message: string): boolean {
  const text = message.replace(/\s+/g, " ").trim();
  if (!text) return false;
  if (STANDALONE.test(text)) return true;
  return PROMISE_THEN_OUTCOME.test(text) || OUTCOME_THEN_PROMISE.test(text);
}

/**
 * Appended to the knowledge query so the legitimacy / scam-awareness article (KB node
 * "Cara Verifikasi Legalitas dan Waspada Penipuan") is retrieved next to the question itself.
 */
export const PROFIT_GUARANTEE_RETRIEVAL_HINT = "cara verifikasi legalitas perusahaan dan waspada penipuan investasi janji keuntungan pasti";

/** Prompt rule used when a profit-guarantee question reaches the answer model. */
export const PROFIT_GUARANTEE_PROMPT_RULE =
  "JAMINAN PROFIT: customer menanyakan atau mengklaim jaminan untung / garansi tidak rugi. Ini BUKAN pertanyaan yang butuh data di referensi. Jika pesan yang sama juga menanyakan hal lain yang punya data di referensi (misalnya modal awal, setoran minimum, biaya), JAWAB bagian itu LEBIH DULU dengan angka persis dari referensi, lalu lanjutkan dengan bagian jaminan; jangan membuka jawaban dengan 'Namun' atau 'Perlu diingat' dan jangan melewatkan bagian yang bisa dijawab. Untuk bagian jaminan — jawab langsung: (1) tegaskan TIDAK ADA jaminan keuntungan dan hasil trading tidak bisa dipastikan, (2) tegaskan trading berisiko rugi, termasuk kehilangan sebagian atau seluruh modal, (3) jangan menyebut persentase atau angka keuntungan apa pun, (4) jika referensi memuat panduan verifikasi legalitas / waspada penipuan, rujuk isinya (cara memastikan legalitas perusahaan dan waspada pihak yang menjanjikan untung pasti). JANGAN menjawab 'informasi belum tersedia' dan jangan menawarkan agent hanya karena pertanyaan ini.";

/** Extra allowance for the grounding reviewer: the mandatory risk statement is policy, not a KB claim. */
export const PROFIT_GUARANTEE_REVIEW_RULE =
  "PENGECUALIAN: pernyataan bahwa keuntungan tidak dapat dijamin dan trading berisiko rugi adalah kebijakan wajib, BUKAN klaim faktual yang harus tertulis di dokumen. Jangan masukkan pernyataan itu ke fabricatedClaims dan jangan set grounded=false hanya karena itu.";

/** Fixed answer for when no knowledge was retrieved at all. Never promises, never says "info belum tersedia". */
export function profitGuaranteeAnswer(language: string): string {
  return language.trim().toLowerCase().startsWith("en")
    ? "I'm sorry, but no profit can be guaranteed, and trading carries the risk of loss, including losing part or all of your capital, so I can't give you a percentage of returns or promise you won't lose. Please be cautious of anyone who promises guaranteed profit, and verify a company's legitimacy through official channels before depositing."
    : "Mohon maaf kak, tidak ada jaminan keuntungan dalam trading. Hasilnya tidak bisa dipastikan dan trading berisiko rugi, termasuk kehilangan sebagian atau seluruh modal, jadi saya tidak bisa menyebut persentase untung atau menjamin kakak tidak rugi. Waspada terhadap pihak mana pun yang menjanjikan untung pasti, dan pastikan legalitas perusahaan lewat kanal resmi sebelum melakukan deposit.";
}
