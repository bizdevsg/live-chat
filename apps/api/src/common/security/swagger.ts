import { timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

export interface SwaggerEnv {
  NODE_ENV?: string;
  ENABLE_SWAGGER?: string;
  SWAGGER_USER?: string;
  SWAGGER_PASSWORD?: string;
}

/**
 * Swagger is enabled when ENABLE_SWAGGER=true. When the variable is unset it defaults to
 * enabled everywhere except NODE_ENV=production (SC-079a).
 */
export function isSwaggerEnabled(env: SwaggerEnv): boolean {
  const flag = env.ENABLE_SWAGGER?.trim().toLowerCase();
  if (flag === "true") return true;
  if (flag === "false") return false;
  return env.NODE_ENV !== "production";
}

function safeEqual(a: string, b: string) {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

/**
 * Basic-auth middleware for the Swagger routes. Returns null when no credentials are configured
 * (no protection). Both SWAGGER_USER and SWAGGER_PASSWORD must be set to activate it.
 */
export function createSwaggerBasicAuth(env: SwaggerEnv) {
  const user = env.SWAGGER_USER?.trim();
  const password = env.SWAGGER_PASSWORD;
  if (!user || !password) return null;

  return (req: Request, res: Response, next: NextFunction) => {
    const header = req.headers.authorization ?? "";
    if (header.startsWith("Basic ")) {
      const decoded = Buffer.from(header.slice(6), "base64").toString("utf8");
      const index = decoded.indexOf(":");
      if (index >= 0 && safeEqual(decoded.slice(0, index), user) && safeEqual(decoded.slice(index + 1), password)) {
        next();
        return;
      }
    }
    res.setHeader("WWW-Authenticate", 'Basic realm="SolidChat API docs"');
    res.status(401).send("Authentication required");
  };
}
