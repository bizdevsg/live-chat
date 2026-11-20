import type { Request, Response } from "express";
import { createSwaggerBasicAuth, isSwaggerEnabled } from "./swagger";

describe("isSwaggerEnabled", () => {
  it("is disabled by default in production", () => {
    expect(isSwaggerEnabled({ NODE_ENV: "production" })).toBe(false);
  });
  it("is enabled by default outside production", () => {
    expect(isSwaggerEnabled({ NODE_ENV: "development" })).toBe(true);
    expect(isSwaggerEnabled({})).toBe(true);
  });
  it("honours an explicit ENABLE_SWAGGER", () => {
    expect(isSwaggerEnabled({ NODE_ENV: "production", ENABLE_SWAGGER: "true" })).toBe(true);
    expect(isSwaggerEnabled({ NODE_ENV: "development", ENABLE_SWAGGER: "false" })).toBe(false);
  });
});

describe("createSwaggerBasicAuth", () => {
  const run = (env: Parameters<typeof createSwaggerBasicAuth>[0], authorization?: string) => {
    const mw = createSwaggerBasicAuth(env)!;
    const res = { setHeader: jest.fn(), status: jest.fn().mockReturnThis(), send: jest.fn() };
    const next = jest.fn();
    mw({ headers: { authorization } } as Request, res as unknown as Response, next);
    return { res, next };
  };
  const basic = (v: string) => `Basic ${Buffer.from(v).toString("base64")}`;

  it("returns null without credentials", () => {
    expect(createSwaggerBasicAuth({})).toBeNull();
    expect(createSwaggerBasicAuth({ SWAGGER_USER: "a" })).toBeNull();
  });
  it("rejects missing or wrong credentials with 401", () => {
    const env = { SWAGGER_USER: "u", SWAGGER_PASSWORD: "p:w" };
    expect(run(env).res.status).toHaveBeenCalledWith(401);
    expect(run(env, basic("u:wrong")).res.status).toHaveBeenCalledWith(401);
  });
  it("accepts correct credentials (password may contain colons)", () => {
    const { next } = run({ SWAGGER_USER: "u", SWAGGER_PASSWORD: "p:w" }, basic("u:p:w"));
    expect(next).toHaveBeenCalled();
  });
});
