import { expect, test } from "@playwright/test";
import { startUnitDb } from "../support/unit-db";
import { POST as signUp } from "../../app/api/newsletter/route";
import { POST as confirm } from "../../app/api/newsletter/confirm/route";
import { POST as unsubscribe } from "../../app/api/newsletter/unsubscribe/route";
import { jsonLdHtml } from "../../lib/json-ld";
import { findOrphans, MIN_ORPHAN_AGE_MS, referencedKeys } from "../../lib/storage-audit";
import { switchedOffCategoryDestination } from "../../lib/unavailable-product";
import { newsletterConfirmUrl, unsubscribeToken, verifyNewsletterConfirmToken, verifyUnsubscribeToken } from "../../lib/unsubscribe";

test.describe("structured data", () => {
  test("a closing script tag typed as a product name cannot end the script element, and search engines still read the same words", () => {
    const data = { name: "</script><script>alert(1)</script>", list: ["a < b", "<!--"] };
    const { __html } = jsonLdHtml(data);
    expect(__html).not.toContain("<");
    expect(JSON.parse(__html)).toEqual(data);
  });
});

test.describe("clean-up of stored pictures", () => {
  const now = Date.parse("2026-12-20T12:00:00Z");
  test("every picture and its smaller copies count as used; empty places are skipped", () => {
    expect([...referencedKeys([{ key: "site/a.jpg", widths: [320, 640] }, { key: "charts/b.png" }, { key: null, widths: [320] }])]).toEqual(["site/a.jpg", "site/a-w320.webp", "site/a-w640.webp", "charts/b.png"]);
  });
  test("only unused files older than 48 hours are removed; a file of unknown age is kept", () => {
    const at = (age: number) => new Date(now - age);
    const files = [
      { key: "used", modifiedAt: at(MIN_ORPHAN_AGE_MS * 9) },
      { key: "exactly", modifiedAt: at(MIN_ORPHAN_AGE_MS) },
      { key: "just-under", modifiedAt: at(MIN_ORPHAN_AGE_MS - 1) },
      { key: "unknown" },
    ];
    const { orphans, tooNew } = findOrphans(files, new Set(["used"]), now);
    expect(orphans.map((file) => file.key)).toEqual(["exactly"]);
    expect(tooNew.map((file) => file.key)).toEqual(["just-under", "unknown"]);
  });
});

test.describe("old category addresses", () => {
  test("are only sent elsewhere while the category is switched off", () => {
    expect(switchedOffCategoryDestination("pants", ["shirts"])).toBe("/shop?notice=unavailable");
    expect(switchedOffCategoryDestination("pants", ["shirts", "pants"])).toBeNull();
    expect(switchedOffCategoryDestination("accessories", ["leather-accessories"])).toBe("/collections/leather-accessories?notice=unavailable");
    expect(switchedOffCategoryDestination("accessories", [])).toBe("/shop?notice=unavailable"); // never to another page that is switched off
    for (const slug of ["nonsense", "constructor", "toString", ""]) expect(switchedOffCategoryDestination(slug, []), slug).toBeNull();
  });
});

test.describe("newsletter sign-up needs a confirmation", () => {
  let store: ReturnType<typeof startUnitDb>;
  const saved = { fetch: globalThis.fetch, cron: process.env.CRON_SECRET };
  let mails: Array<{ to: string[]; html: string }> = [];
  let mailWorks = true;

  test.beforeAll(() => {
    store = startUnitDb();
    process.env.CRON_SECRET = "unit-test-only";
    process.env.RESEND_API_KEY = "unit-test-only";
    globalThis.fetch = (async (_url: unknown, init?: RequestInit) => {
      if (!mailWorks) return new Response("{}", { status: 500 });
      mails.push(JSON.parse(String(init?.body)));
      return Response.json({ id: "x" });
    }) as typeof fetch;
  });
  test.afterAll(() => {
    globalThis.fetch = saved.fetch;
    delete process.env.RESEND_API_KEY;
    if (saved.cron === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = saved.cron;
    store.stop();
  });
  test.beforeEach(() => {
    mails = [];
    mailWorks = true;
    store.raw.exec("delete from subscribers; delete from login_attempts; delete from api_usage;");
  });

  const post = (handler: (request: Request) => Promise<Response>, body: unknown, ip = "10.0.0.1") =>
    handler(new Request("http://shop.test/api", { method: "POST", headers: { "Content-Type": "application/json", "cf-connecting-ip": ip, "x-forwarded-for": ip }, body: JSON.stringify(body) }));
  const status = (email: string) => (store.raw.prepare("select status from subscribers where email = ?").get(email) as { status: string } | undefined)?.status;
  const tokenFor = async (email: string) => new URL(await newsletterConfirmUrl("http://shop.test", email)).searchParams.get("t") as string;

  test("typing an address only sends an e-mail; pressing the button behind its link joins the list", async () => {
    expect((await post(signUp, { email: "Ali@Example.com" })).status).toBe(202);
    expect(status("ali@example.com")).toBe("pending");
    expect(mails).toHaveLength(1);
    expect(mails[0].html).toContain("/newsletter/confirm?e=ali%40example.com");
    // asking again straight away does not send a second e-mail
    expect((await post(signUp, { email: "ali@example.com" })).status).toBe(202);
    expect(mails).toHaveLength(1);

    expect((await post(confirm, { e: "ali@example.com", t: "0".repeat(32) })).status).toBe(400);
    expect(status("ali@example.com")).toBe("pending");
    const t = await tokenFor("ali@example.com");
    expect((await post(confirm, { e: "ali@example.com", t })).status).toBe(200);
    expect((await post(confirm, { e: "ali@example.com", t })).status).toBe(200); // pressed twice
    expect(status("ali@example.com")).toBe("subscribed");
  });

  test("someone already on the list stays on it, gets no e-mail, and the answer does not give that away", async () => {
    store.raw.prepare("insert into subscribers (email, status) values ('old@example.com', 'subscribed')").run();
    const known = await post(signUp, { email: "old@example.com" });
    const stranger = await post(signUp, { email: "new@example.com" });
    expect([known.status, await known.text()]).toEqual([stranger.status, await stranger.text()]);
    expect(status("old@example.com")).toBe("subscribed");
    expect(mails.map((mail) => mail.to[0])).toEqual(["new@example.com"]);
  });

  test("unsubscribing still works, and an old confirmation link cannot undo it; signing up again asks again", async () => {
    await post(signUp, { email: "u@example.com" });
    const t = await tokenFor("u@example.com");
    await post(confirm, { e: "u@example.com", t });
    expect((await post(unsubscribe, { e: "u@example.com", t: await unsubscribeToken("u@example.com") })).status).toBe(200);
    expect(status("u@example.com")).toBe("unsubscribed");
    expect((await post(confirm, { e: "u@example.com", t })).status).toBe(409);
    expect(status("u@example.com")).toBe("unsubscribed");
    await post(signUp, { email: "u@example.com" });
    expect(status("u@example.com")).toBe("pending");
  });

  test("a confirm link is not an unsubscribe link, nor the other way round", async () => {
    expect(await verifyUnsubscribeToken("a@b.pk", await tokenFor("a@b.pk"))).toBe(false);
    expect(await verifyNewsletterConfirmToken("a@b.pk", await unsubscribeToken("a@b.pk"))).toBe(false);
  });

  test("when the e-mail cannot go out nothing is stored and the shopper is told", async () => {
    mailWorks = false;
    expect((await post(signUp, { email: "x@example.com" })).status).toBe(503);
    expect(status("x@example.com")).toBeUndefined();
  });

  test("a flood from one address is stopped after 25", async () => {
    const codes: number[] = [];
    for (let i = 0; i < 27; i++) codes.push((await post(signUp, { email: `flood${i}@example.com` }, "10.9.9.9")).status);
    expect(codes.slice(0, 25).every((code) => code === 202)).toBe(true);
    expect(codes.slice(25)).toEqual([429, 429]);
  });

  test("the human check is asked for when both of its keys are set", async () => {
    process.env.TURNSTILE_SECRET_KEY = "s";
    process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY = "p";
    try {
      expect((await post(signUp, { email: "bot@example.com" })).status).toBe(400);
      expect(status("bot@example.com")).toBeUndefined();
    } finally {
      delete process.env.TURNSTILE_SECRET_KEY;
      delete process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY;
    }
  });
});
