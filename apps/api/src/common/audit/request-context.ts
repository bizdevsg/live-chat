import { AsyncLocalStorage } from "node:async_hooks";

/** Who/where a request came from, made available to services without threading `req` through. */
export interface RequestContext {
  ipAddress?: string | null;
  userAgent?: string | null;
  requestId?: string | null;
}

const storage = new AsyncLocalStorage<RequestContext>();

export function runWithRequestContext<T>(context: RequestContext, fn: () => T): T {
  return storage.run(context, fn);
}

export function getRequestContext(): RequestContext {
  return storage.getStore() ?? {};
}

/** Real client address for a Socket.IO handshake, honouring the first X-Forwarded-For hop. */
export function contextFromHandshake(
  handshake: { address?: string; headers?: Record<string, string | string[] | undefined> },
  requestId: string,
): RequestContext {
  const forwarded = handshake.headers?.["x-forwarded-for"];
  const firstHop = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim();
  const userAgent = handshake.headers?.["user-agent"];
  return {
    ipAddress: firstHop || handshake.address || null,
    userAgent: (Array.isArray(userAgent) ? userAgent[0] : userAgent) ?? null,
    requestId,
  };
}
