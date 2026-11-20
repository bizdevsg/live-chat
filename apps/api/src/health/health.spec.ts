import { ServiceUnavailableException } from "@nestjs/common";
import type { Request } from "express";
import { HealthController } from "./health.controller";
import { canSeeHealthDetails, isInternalAddress } from "./health-access";

describe("isInternalAddress", () => {
  it.each(["127.0.0.1", "::1", "10.0.3.4", "172.16.0.9", "172.31.255.1", "192.168.1.20", "::ffff:172.18.0.5", "fd00::1", "fe80::1"])(
    "treats %s as internal",
    (ip) => expect(isInternalAddress(ip)).toBe(true),
  );
  it.each(["8.8.8.8", "203.0.113.7", "172.32.0.1", "172.15.0.1", "2001:db8::1", "", undefined])("treats %s as public", (ip) =>
    expect(isInternalAddress(ip as string | undefined)).toBe(false),
  );
});

describe("canSeeHealthDetails", () => {
  it("allows a matching internal token from a public address", () => {
    expect(canSeeHealthDetails({ ip: "203.0.113.7", token: "t".repeat(20), expectedToken: "t".repeat(20) })).toBe(true);
  });
  it("rejects a wrong or missing token from a public address", () => {
    expect(canSeeHealthDetails({ ip: "203.0.113.7", token: "wrong", expectedToken: "t".repeat(20) })).toBe(false);
    expect(canSeeHealthDetails({ ip: "203.0.113.7", expectedToken: "t".repeat(20) })).toBe(false);
    expect(canSeeHealthDetails({ ip: "203.0.113.7", token: "anything" })).toBe(false);
  });
  it("allows private-network callers without a token", () => {
    expect(canSeeHealthDetails({ ip: "172.18.0.5" })).toBe(true);
  });
});

describe("HealthController (UAT item 15)", () => {
  const detail = { status: "ok", info: { mysql: { status: "up" }, redis: { status: "up" } }, error: {}, details: { mysql: { status: "up" }, redis: { status: "up" } } };

  function make(opts: { fail?: boolean; token?: string } = {}) {
    const health = {
      check: jest.fn(async () => {
        if (opts.fail) throw new ServiceUnavailableException({ status: "error", error: { redis: { status: "down" } } });
        return detail;
      }),
    };
    return new HealthController(
      health as never,
      { pingCheck: jest.fn() } as never,
      {} as never,
      { ping: jest.fn() } as never,
      { get: (key: string) => (key === "HEALTH_INTERNAL_TOKEN" ? opts.token : undefined) } as never,
    );
  }
  const req = (ip: string) => ({ ip }) as Request;

  it("hides mysql/redis detail from a public caller", async () => {
    expect(await make().ready(req("203.0.113.7"))).toEqual({ status: "ok" });
    expect(await make().check(req("203.0.113.7"))).toEqual({ status: "ok" });
  });

  it("shows full detail to a private-network caller", async () => {
    expect(await make().ready(req("172.18.0.5"))).toEqual(detail);
  });

  it("shows full detail to a public caller that presents the internal token", async () => {
    const token = "s3cret-health-token";
    expect(await make({ token }).ready(req("203.0.113.7"), token)).toEqual(detail);
    expect(await make({ token }).ready(req("203.0.113.7"), "wrong")).toEqual({ status: "ok" });
  });

  it("returns 503 without component names when a check fails for a public caller", async () => {
    const error = await make({ fail: true }).ready(req("203.0.113.7")).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ServiceUnavailableException);
    expect(JSON.stringify((error as ServiceUnavailableException).getResponse())).toBe('{"status":"error"}');
  });

  it("keeps the detail in the 503 for an internal caller", async () => {
    const error = await make({ fail: true }).ready(req("127.0.0.1")).catch((e: unknown) => e);
    expect(JSON.stringify((error as ServiceUnavailableException).getResponse())).toContain("redis");
  });

  it("leaves /health/live public and minimal", () => {
    expect(make().live()).toEqual({ status: "ok" });
  });
});
