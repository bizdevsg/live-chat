/**
 * Normalises user-submitted chat text for storage: removes non-printable control characters
 * (keeping newlines and tabs) and trims the ends. It deliberately does NOT strip anything that
 * looks like an HTML tag — doing so deleted legitimate text such as "5 < 10 dan 10 > 5" (SC-019).
 * XSS is prevented at render time instead: the widget and dashboard render message text as React
 * text nodes (never dangerouslySetInnerHTML), and `escapeHtml` produces the `contentSanitized`
 * copy that is safe to drop into an HTML context.
 */
export function sanitizePlainText(input: string): string {
  let result = "";
  for (const char of input) {
    const code = char.codePointAt(0) ?? 0;
    const isControl = code < 0x20 && char !== "\n" && char !== "\t";
    if (!isControl) result += char;
  }
  return result.trim();
}

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

/** Escapes the characters that are significant in HTML so the text can never be parsed as markup. */
export function escapeHtml(input: string): string {
  return input.replace(/[&<>"']/g, (char) => HTML_ESCAPES[char] ?? char);
}

export function truncate(input: string, maxLength: number): string {
  return input.length > maxLength ? `${input.slice(0, maxLength)}…` : input;
}
