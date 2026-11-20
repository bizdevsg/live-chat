/**
 * One first-person voice for every customer-facing AI text (UAT item 14): "saya" for the AI and
 * "kak" / "kakak" for the customer. Replies used to mix "aku" and "saya" because the model followed
 * the site prompt on some turns and our fixed fallback strings on others.
 */

/** Instruction added to every customer-facing system prompt. */
export const VOICE_PROMPT_RULE =
  "GAYA BAHASA: saat menulis dalam bahasa Indonesia, sebut diri sendiri dengan 'saya' (JANGAN 'aku') dan sapa customer dengan 'kak' atau 'kakak' (JANGAN 'kamu', 'Anda', atau 'lu'). Pakai satu gaya ini secara konsisten dari awal sampai akhir jawaban.";

/**
 * Safety net for the model drifting from VOICE_PROMPT_RULE: rewrites the standalone first-person
 * pronoun "aku" to "saya", keeping capitalisation. Word-boundary matching leaves "akun", "akulah" and
 * similar words untouched. English text is never affected.
 */
export function normalizeAiVoice(text: string): string {
  return text.replace(/\b(aku)\b/gi, (match) => (match[0] === "A" ? "Saya" : "saya"));
}
