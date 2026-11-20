/**
 * SC-079b: the access token lives only in memory (lost on reload, restored through
 * POST /auth/refresh using the HttpOnly refresh cookie). The refresh token is never
 * readable by page scripts — the API keeps it in an HttpOnly cookie.
 */
const LEGACY_KEYS = ["solidchat_dashboard_access_token", "solidchat_dashboard_refresh_token"];

let accessToken: string | null = null;

/** Remove tokens left in localStorage by older dashboard versions. */
function purgeLegacyStorage() {
  if (typeof window === "undefined") return;
  try {
    for (const key of LEGACY_KEYS) window.localStorage.removeItem(key);
  } catch {
    // storage may be unavailable (private mode); nothing to purge then.
  }
}

purgeLegacyStorage();

export const authTokenStore = {
  getAccessToken() {
    return accessToken;
  },
  setAccessToken(token: string) {
    accessToken = token;
  },
  clear() {
    accessToken = null;
    purgeLegacyStorage();
  },
};
