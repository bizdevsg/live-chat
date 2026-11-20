import { timingSafeEqual } from "node:crypto";

/**
 * Decides who may see component details (mysql / redis) on the health endpoints (UAT item 15).
 * Anyone can ask "is it up?"; only an internal caller can ask "which part is down?".
 */

function isPrivateIpv4(ip: string): boolean {
  const parts = ip.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts as [number, number, number, number];
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

/** Loopback, RFC1918 private ranges and IPv6 unique-local / link-local, incl. IPv4-mapped IPv6. */
export function isInternalAddress(rawIp: string | undefined | null): boolean {
  if (!rawIp) return false;
  const ip = rawIp.trim().toLowerCase();
  if (ip === "::1") return true;
  const mapped = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
  if (isPrivateIpv4(mapped)) return true;
  return /^f[cd][0-9a-f]{2}:/.test(ip) || /^fe[89ab][0-9a-f]:/.test(ip);
}

function tokensMatch(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * True when the request carries the internal token (HEALTH_INTERNAL_TOKEN, header `x-health-token`) or
 * comes from an internal network address. Behind nginx `req.ip` is the real client (trust proxy +
 * X-Forwarded-For), so a public caller is never mistaken for the proxy.
 */
export function canSeeHealthDetails(input: { ip?: string | null; token?: string | string[] | undefined; expectedToken?: string | undefined }): boolean {
  const expected = input.expectedToken?.trim();
  const provided = Array.isArray(input.token) ? input.token[0] : input.token;
  if (expected && provided && tokensMatch(provided, expected)) return true;
  return isInternalAddress(input.ip);
}
