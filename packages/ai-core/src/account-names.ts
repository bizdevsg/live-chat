/**
 * Account type names. The account lineup was renamed:
 *   Akun Prime   -> Akun Mini
 *   Akun Reguler -> Akun Standard
 *   Akun Micro   -> new account type
 * Customers (and older knowledge-base text) may still use the old names, so the old names are
 * rewritten to the current ones before search and before the model sees them, and again on
 * anything shown to the customer.
 */

/** Keeps the capitalisation style of the word being replaced ("Prime" -> "Mini", "PRIME" -> "MINI"). */
function matchCase(source: string, replacement: string): string {
  if (source.length > 1 && source === source.toUpperCase()) return replacement.toUpperCase();
  if (source[0] === source[0]?.toUpperCase() && source[0] !== source[0]?.toLowerCase()) {
    return replacement[0]!.toUpperCase() + replacement.slice(1);
  }
  return replacement;
}

const LEGACY_NAME = "(?:prime|reguler|regular)";
const NEW_NAME: Record<string, string> = { prime: "mini", reguler: "standard", regular: "standard" };

function renameLegacy(word: string): string {
  return matchCase(word, NEW_NAME[word.toLowerCase()] ?? word);
}

/**
 * "akun prime" -> "akun mini", "akun reguler"/"akun regular" -> "akun standard" (case-insensitive,
 * also "prime account" / "regular account"). Only the account-type phrases are touched, so
 * "Solid Prime AI" and an ordinary "regular" elsewhere stay as they are.
 */
export function normalizeAccountNames(text: string): string {
  return text
    .replace(new RegExp(`(\\b(?:akun|account)\\s+)(${LEGACY_NAME})\\b`, "gi"), (_m, lead: string, name: string) => `${lead}${renameLegacy(name)}`)
    .replace(new RegExp(`\\b(${LEGACY_NAME})(\\s+account)\\b`, "gi"), (_m, name: string, tail: string) => `${renameLegacy(name)}${tail}`);
}

/**
 * Same rename for text shown to the customer, plus the "Akun Mini (Akun Prime)" style aliases that
 * would otherwise turn into "Akun Mini (Akun Mini)".
 */
export function stripLegacyAccountNames(text: string): string {
  const withoutAliases = text
    .replace(new RegExp(`(\\bakun\\s+(?:mini|standard))\\s*\\(\\s*(?:akun\\s+)?${LEGACY_NAME}\\s*\\)`, "gi"), "$1")
    .replace(new RegExp(`(\\baccount\\s+(?:mini|standard))\\s*\\(\\s*(?:account\\s+)?${LEGACY_NAME}\\s*\\)`, "gi"), "$1");
  return normalizeAccountNames(withoutAliases);
}
