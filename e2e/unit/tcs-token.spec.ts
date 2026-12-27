import { expect, test } from "@playwright/test";
import { isTcsConfigured } from "../../lib/tcs";

const KEYS = ["TCS_USERNAME", "TCS_PASSWORD", "TCS_ACCESS_TOKEN", "TCS_ACCOUNT_NO", "TCS_COST_CENTER_CODE"] as const;

test.describe("TCS: ways of being let in", () => {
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

  test("username and password with the account numbers: connected", () => {
    Object.assign(process.env, { TCS_USERNAME: "u", TCS_PASSWORD: "p", TCS_ACCOUNT_NO: "1", TCS_COST_CENTER_CODE: "01" });
    expect(isTcsConfigured()).toBe(true);
  });

  test("a ready-made access token replaces the username and password", () => {
    Object.assign(process.env, { TCS_ACCESS_TOKEN: "token", TCS_ACCOUNT_NO: "1", TCS_COST_CENTER_CODE: "01" });
    expect(isTcsConfigured()).toBe(true);
  });

  test("a token alone is not enough: the account number and cost centre are still needed", () => {
    process.env.TCS_ACCESS_TOKEN = "token";
    expect(isTcsConfigured()).toBe(false);
  });

  test("a token that is only spaces or a line break counts as no token", () => {
    Object.assign(process.env, { TCS_ACCESS_TOKEN: " \n", TCS_ACCOUNT_NO: "1", TCS_COST_CENTER_CODE: "01" });
    expect(isTcsConfigured()).toBe(false);
  });

  test("a username that is only spaces is no username", () => {
    Object.assign(process.env, { TCS_USERNAME: "  ", TCS_PASSWORD: "p", TCS_ACCOUNT_NO: "1", TCS_COST_CENTER_CODE: "01" });
    expect(isTcsConfigured()).toBe(false);
  });
});
