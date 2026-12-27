import { expect, test } from "@playwright/test";
import { cancelTcsParcel, cleanCnic, fetchTcsLabel, forgetTcsLoginForTests, isTcsConfigured, testTcsConnection } from "../../lib/tcs";

const KEYS = ["TCS_USERNAME", "TCS_PASSWORD", "TCS_ACCESS_TOKEN", "TCS_ACCOUNT_NO", "TCS_COST_CENTER_CODE", "TCS_BASE_URL", "TCS_ENV"] as const;

test.describe.configure({ mode: "serial" });
test.describe("TCS: the package's bearer token and the login's token", () => {
  const saved: Record<string, string | undefined> = {};
  test.beforeEach(() => {
    for (const key of KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });
  test.afterEach(() => {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  });

  test("nothing is set: not connected", () => {
    expect(isTcsConfigured()).toBe(false);
  });

  test("username, password and the account numbers make it connected; the package token is optional", () => {
    Object.assign(process.env, { TCS_USERNAME: "u", TCS_PASSWORD: "p", TCS_ACCOUNT_NO: "1", TCS_COST_CENTER_CODE: "01" });
    expect(isTcsConfigured()).toBe(true);
    process.env.TCS_ACCESS_TOKEN = "package-token";
    expect(isTcsConfigured()).toBe(true);
  });

  test("the package token alone is not enough: the login is still needed", () => {
    Object.assign(process.env, { TCS_ACCESS_TOKEN: "package-token", TCS_ACCOUNT_NO: "1", TCS_COST_CENTER_CODE: "01" });
    expect(isTcsConfigured()).toBe(false);
  });

  test("a username that is only spaces is no username", () => {
    Object.assign(process.env, { TCS_USERNAME: "  ", TCS_PASSWORD: "p", TCS_ACCOUNT_NO: "1", TCS_COST_CENTER_CODE: "01" });
    expect(isTcsConfigured()).toBe(false);
  });

  test("the package token is sent on the login and on every call, and the login's token goes in the request itself", async () => {
    const seen: Array<{ path: string; authorization?: string; body?: Record<string, unknown> }> = [];
    const realFetch = globalThis.fetch;
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input));
      const authorization = new Headers(init?.headers).get("authorization") ?? undefined;
      seen.push({ path: url.pathname + (url.searchParams.has("accesstoken") ? `?accesstoken=${url.searchParams.get("accesstoken")}` : ""), authorization, body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined });
      if (url.pathname === "/ecom/api/authentication/token") {
        return authorization === "Bearer package-token" ? json({ accesstoken: "login-token", expiry: "2099-01-01T00:00:00Z", message: "success" }) : json({}, 401);
      }
      return json({ status: true, message: "ok" });
    }) as typeof fetch;
    try {
      forgetTcsLoginForTests();
      Object.assign(process.env, { TCS_USERNAME: "u", TCS_PASSWORD: "p", TCS_ACCOUNT_NO: "1", TCS_COST_CENTER_CODE: "01", TCS_ACCESS_TOKEN: " package-token\n", TCS_BASE_URL: "http://tcs.test" });
      const connection = await testTcsConnection();
      expect(connection, JSON.stringify(connection)).toMatchObject({ ok: true });
      await cancelTcsParcel("123456789012");
      await fetchTcsLabel("123456789012");
      expect(seen.find((call) => call.path === "/ecom/api/authentication/token")?.authorization).toBe("Bearer package-token");
      const cancel = seen.find((call) => call.path === "/ecom/api/booking/cancel");
      expect(cancel?.authorization).toBe("Bearer package-token");
      expect(cancel?.body?.accesstoken).toBe("login-token");
      const label = seen.find((call) => call.path.startsWith("/ecom/api/print/label"));
      expect(label?.authorization).toBe("Bearer package-token");
      expect(label?.path).toContain("accesstoken=login-token");
    } finally {
      globalThis.fetch = realFetch;
      forgetTcsLoginForTests();
    }
  });
});

test.describe("TCS: the customer's CNIC", () => {
  test("dashes and spaces are removed; only 13 digits count", () => {
    expect(cleanCnic("35202-1234567-1")).toBe("3520212345671");
    expect(cleanCnic(" 35202 1234567 1 ")).toBe("3520212345671");
    expect(cleanCnic("3520212345671")).toBe("3520212345671");
    expect(cleanCnic("35202-1234567")).toBeNull();
    expect(cleanCnic("352021234567123")).toBeNull();
    expect(cleanCnic("")).toBeNull();
    expect(cleanCnic(null)).toBeNull();
  });
});
