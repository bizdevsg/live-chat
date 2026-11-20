import { authTokenStore } from "./auth-token-store";

const API_URL = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

export class ApiError extends Error {
  constructor(
    public code: string,
    message: string,
    public status: number,
    public requestId?: string,
  ) {
    super(message);
  }
}

interface ApiEnvelope<T> {
  success: boolean;
  data?: T;
  error?: { code: string; message: string; requestId: string };
}

interface AuthTokensResponse {
  accessToken: string;
  expiresIn: number;
}

// Tells the API to keep the refresh token in the HttpOnly cookie only (SC-079b).
const COOKIE_AUTH_HEADER = { "X-Auth-Mode": "cookie" } as const;

// Endpoints that must never trigger a refresh-and-retry loop.
const NO_REFRESH_PATHS = ["/auth/login", "/auth/refresh", "/auth/logout", "/auth/forgot-password", "/auth/reset-password"];
const shouldRefreshOn401 = (path: string) => !NO_REFRESH_PATHS.some((p) => path.includes(p));

let refreshPromise: Promise<boolean> | null = null;

async function tryRefresh(): Promise<boolean> {
  refreshPromise ??= fetch(`${API_URL}/api/v1/auth/refresh`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", ...COOKIE_AUTH_HEADER },
    body: JSON.stringify({}),
  })
    .then(async (res) => {
      if (!res.ok) return false;
      const body = (await res.json().catch(() => ({}))) as ApiEnvelope<AuthTokensResponse>;
      if (!body.success || !body.data?.accessToken) return false;
      authTokenStore.setAccessToken(body.data.accessToken);
      return true;
    })
    .finally(() => {
      refreshPromise = null;
    });
  return refreshPromise;
}

async function request<T>(path: string, init: RequestInit = {}, retry = true): Promise<T> {
  const accessToken = authTokenStore.getAccessToken();
  const response = await fetch(`${API_URL}${path}`, {
    ...init,
    credentials: "include",
    headers: {
      ...(init.body instanceof FormData ? {} : { "Content-Type": "application/json" }),
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...(path.includes("/auth/login") ? COOKIE_AUTH_HEADER : {}),
      ...init.headers,
    },
  });

  if (response.status === 401 && retry && shouldRefreshOn401(path)) {
    const refreshed = await tryRefresh();
    if (refreshed) return request<T>(path, init, false);
  }

  const body = (await response.json().catch(() => ({}))) as ApiEnvelope<T>;
  if (!response.ok || body.success === false) {
    if (response.status === 401) authTokenStore.clear();
    throw new ApiError(
      body.error?.code ?? "UNKNOWN_ERROR",
      body.error?.message ?? "Terjadi kesalahan tak terduga.",
      response.status,
      body.error?.requestId,
    );
  }

  if ((path === "/api/v1/auth/login" || path === "/api/v1/auth/refresh") && body.data && typeof body.data === "object") {
    const authData = body.data as Partial<AuthTokensResponse>;
    if (authData.accessToken) authTokenStore.setAccessToken(authData.accessToken);
  }

  return body.data as T;
}

/** GET a binary response (e.g. a ZIP export) with the same auth, refresh and error handling as `request`. */
async function requestBlob(path: string, retry = true): Promise<Blob> {
  const accessToken = authTokenStore.getAccessToken();
  const response = await fetch(`${API_URL}${path}`, {
    method: "GET",
    credentials: "include",
    headers: accessToken ? { Authorization: `Bearer ${accessToken}` } : {},
  });

  if (response.status === 401 && retry && shouldRefreshOn401(path)) {
    const refreshed = await tryRefresh();
    if (refreshed) return requestBlob(path, false);
  }

  if (!response.ok) {
    const body = (await response.json().catch(() => ({}))) as ApiEnvelope<unknown>;
    if (response.status === 401) authTokenStore.clear();
    throw new ApiError(
      body.error?.code ?? "UNKNOWN_ERROR",
      body.error?.message ?? "Terjadi kesalahan tak terduga.",
      response.status,
      body.error?.requestId,
    );
  }

  return response.blob();
}

/**
 * Force a one-shot access-token refresh (deduped with any in-flight HTTP refresh).
 * Used by the socket layer so a rejected handshake can recover without a page reload.
 */
export async function refreshAccessToken(): Promise<boolean> {
  return tryRefresh();
}

export const apiClient = {
  get: <T>(path: string) => request<T>(path, { method: "GET" }),
  post: <T>(path: string, data?: unknown) => request<T>(path, { method: "POST", body: data !== undefined ? JSON.stringify(data) : undefined }),
  put: <T>(path: string, data?: unknown) => request<T>(path, { method: "PUT", body: data !== undefined ? JSON.stringify(data) : undefined }),
  delete: <T>(path: string) => request<T>(path, { method: "DELETE" }),
  upload: <T>(path: string, formData: FormData) => request<T>(path, { method: "POST", body: formData }),
  download: (path: string) => requestBlob(path),
};

export { API_URL };
