import type { Request, Response } from "express";
import type { ConfigService } from "@nestjs/config";
import { REFRESH_COOKIE, setAuthCookies, toClientTokens } from "./auth-cookies.util";

const config = { get: (key: string) => (key === "NODE_ENV" ? "production" : undefined) } as unknown as ConfigService;

function req(headers: Record<string, string> = {}, hostname = "chat.example.com") {
  return { headers, hostname, secure: true } as unknown as Request;
}

describe("setAuthCookies", () => {
  function refreshCookieOptions(request: Request) {
    const cookie = jest.fn();
    setAuthCookies(request, { cookie } as unknown as Response, config, "a", "r");
    const call = cookie.mock.calls.find(([name]) => name === REFRESH_COOKIE);
    return call?.[2];
  }

  it("sets an HttpOnly Secure SameSite=Strict refresh cookie scoped to /api/v1/auth", () => {
    expect(refreshCookieOptions(req())).toMatchObject({
      httpOnly: true,
      secure: true,
      sameSite: "strict",
      path: "/api/v1/auth",
    });
  });

  it("keeps SameSite=None for a cross-origin deployment", () => {
    const options = refreshCookieOptions(req({ origin: "https://dash.other.com" }));
    expect(options).toMatchObject({ sameSite: "none", secure: true });
  });
});

describe("toClientTokens", () => {
  const tokens = { accessToken: "a", refreshToken: "r", expiresIn: 900 };
  it("withholds the refresh token from cookie-mode clients", () => {
    expect(toClientTokens(req({ "x-auth-mode": "cookie" }), tokens)).toEqual({ accessToken: "a", expiresIn: 900 });
  });
  it("keeps it for other clients", () => {
    expect(toClientTokens(req(), tokens)).toEqual(tokens);
  });
});
