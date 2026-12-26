import { expect, test } from "@playwright/test";
import { checkoutProblems, sentMessage } from "../../lib/checkout/form-check";
import { fixedSaleWarning } from "../../lib/flash-sale-schema";
import { matchZone } from "../../lib/geo";
import { productImportSchema } from "../../lib/import/product-import-schema";
import { refundAmountProblem } from "../../lib/order-rules";
import { toLocalMobile, toStoredMobile } from "../../lib/phone";
import { discountedPrice } from "../../lib/sale-price";
import { purchasePromise } from "../../lib/shop-rules";
import { orderCheckSiteKey, verifyTurnstileToken } from "../../lib/turnstile";
import { toWhatsAppPhone } from "../../lib/whatsapp";

test.describe("Pakistani mobile numbers", () => {
  test("every usual way of typing one gives the same number", () => {
    for (const typed of ["03001234567", "0300 1234567", "0300-123 4567", "+92 300 1234567", "923001234567", "0092 300 1234567", "00923001234567", "+92 (0)300 1234567", "3001234567", " (0300) 1234567 "]) {
      expect(toLocalMobile(typed), typed).toBe("03001234567");
      expect(toStoredMobile(typed), typed).toBe("+923001234567");
      expect(toWhatsAppPhone(typed), typed).toBe("923001234567");
    }
  });
  test("landlines, too short or too long numbers, foreign numbers and nonsense are refused", () => {
    for (const typed of ["", null, undefined, "abc", "0300123456", "030012345678", "042 35761234", "+44 7700 900123", "+1 212 555 0100", "0000000000", "92", "0092"]) expect(toLocalMobile(typed), String(typed)).toBeNull();
  });
});

test.describe("delivery area of a Pakistani address", () => {
  const zones = [
    { id: "khi", cities: ["Karachi"], provinces: ["Sindh"] },
    { id: "lhr", cities: ["Lahore", "Islamabad", "Rawalpindi"], provinces: ["Punjab"] },
    { id: "rest", cities: [], provinces: ["Punjab", "Sindh", "KPK", "Balochistan", "Gilgit-Baltistan", "Azad Kashmir"] },
  ];
  const at = (city: string, province: string) => matchZone(zones, city, province)?.id ?? null;
  test("Islamabad Capital Territory is Islamabad's area, whatever sector was typed as the city", () => {
    for (const city of ["Islamabad", "G-11", "F-8/3", "Bahria Town", "islamabad.", ""]) expect(at(city, "Islamabad Capital Territory"), city).toBe("lhr");
  });
  test("extra words and short names around a city still find it", () => {
    expect(at("Lahore Cantt.", "Punjab")).toBe("lhr");
    expect(at("DHA, Lahore", "Punjab")).toBe("lhr");
    expect(at("Pindi", "Punjab")).toBe("lhr");
    expect(at("Karachi - Clifton", "Sindh")).toBe("khi");
    expect(at("KHI", "Sindh")).toBe("khi");
  });
  test("a city's name inside another place in another province does not win", () => {
    expect(at("Lahore Colony", "Sindh")).toBe("rest");
    expect(at("Lahori Gate", "Sindh")).toBe("rest"); // not even the same word
  });
  test("a shop without an area for the capital lets the shopper choose", () => {
    expect(matchZone([zones[0], zones[2]], "G-11", "Islamabad Capital Territory")).toBeNull();
  });
});

test.describe("checkout form", () => {
  const good = { customerName: "Ali", customerPhone: "0300 1234567", customerEmail: "", address: "House 1", city: "Lahore", province: "Punjab", zone: "z1" };
  test("a complete form has no problems; the e-mail may stay empty", () => {
    expect(checkoutProblems(good)).toEqual({});
  });
  test("each missing or wrong field gets its own sentence", () => {
    expect(Object.keys(checkoutProblems({}))).toEqual(["customerName", "customerPhone", "address", "city", "province"]);
    expect(checkoutProblems({ ...good, customerPhone: "12345" }).customerPhone).toContain("0300 1234567");
    expect(checkoutProblems({ ...good, customerEmail: "ali@gmail" }).customerEmail).toBeTruthy();
    expect(checkoutProblems({ ...good, zone: "" })).toEqual({ zone: expect.stringContaining("choose the delivery area") });
    expect(checkoutProblems({ ...good, city: "", zone: "" }).zone).toBeUndefined(); // the city comes first
  });
  test("the thank-you page only names what was really sent", () => {
    expect(sentMessage({ email: true, whatsapp: true })).toBe("We have sent the order details to your e-mail and WhatsApp.");
    expect(sentMessage({ email: true, whatsapp: false })).toBe("We have sent the order details to your e-mail.");
    expect(sentMessage({ email: false, whatsapp: false })).toBeNull();
    expect(sentMessage(undefined)).toBeNull();
  });
});

test.describe("prices that must never be given away", () => {
  test("a fixed amount takes at most 80% off", () => {
    expect(discountedPrice(5000, "fixed", 2000)).toBe(3000);
    expect(discountedPrice(2100, "fixed", 2000)).toBe(420);
    expect(discountedPrice(500, "fixed", 1_000_000)).toBe(100);
    expect(discountedPrice(2500, "fixed", 2000)).toBe(500); // exactly 80%
  });
  test("the owner is told which products the amount is too large for", () => {
    const prices = [{ name: "Kurta", price: 5000 }, { name: "Belt", price: 1500 }, { name: "Belt", price: 1600 }];
    expect(fixedSaleWarning("fixed", 2000, prices)).toContain("“Belt”");
    expect(fixedSaleWarning("fixed", 2000, prices)).not.toContain("Kurta");
    expect(fixedSaleWarning("fixed", 1200, prices)).toBeNull();
    expect(fixedSaleWarning("percent", 90, prices)).toBeNull();
  });
  test("an imported product needs a price unless it shows none", () => {
    const product = { name: "A", category: "Shirts", typeLabel: "Shirt", variants: [{ color: "Blue", sku: "A-M", price: 0 }] };
    expect(productImportSchema.safeParse(product).success).toBe(false);
    expect(productImportSchema.safeParse({ ...product, priceOnRequest: true }).success).toBe(true);
    expect(productImportSchema.safeParse({ ...product, comingSoon: true }).success).toBe(true);
    expect(productImportSchema.safeParse({ ...product, variants: [{ color: "Blue", sku: "A-M", price: 100 }] }).success).toBe(true);
  });
  test("a refund is between Rs 1 and what was paid", () => {
    expect(refundAmountProblem(1, 5000)).toBeNull();
    expect(refundAmountProblem(5000, 5000)).toBeNull();
    for (const bad of [0, -1, 5001, Number.NaN]) expect(refundAmountProblem(bad, 5000), String(bad)).toContain("5,000");
    expect(refundAmountProblem(1, undefined)).toBeTruthy();
  });
});

test("the line under Add to bag says only what Settings say", () => {
  const base = { mode: "zones" as const, flatCharge: 250, lowestZoneCharge: 250, freeAbove: 10000, price: 5000, exchangeDays: 7 };
  expect(purchasePromise(base)).toBe("Cash on delivery all over Pakistan. Delivery from Rs. 250. Exchange within 7 days.");
  expect(purchasePromise({ ...base, price: 10000 })).toContain("Free delivery.");
  expect(purchasePromise({ ...base, mode: "flat", flatCharge: 199 })).toContain("Delivery Rs. 199.");
  expect(purchasePromise({ ...base, exchangeDays: 0 })).not.toContain("Exchange");
  expect(purchasePromise({ ...base, lowestZoneCharge: null, exchangeDays: 0 })).toBe("Cash on delivery all over Pakistan.");
});

test.describe("human check on orders", () => {
  const saved = { secret: process.env.TURNSTILE_SECRET_KEY, site: process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY, sandbox: process.env.SANDBOX };
  const set = (secret?: string, site?: string, sandbox?: string) => {
    for (const [key, value] of [["TURNSTILE_SECRET_KEY", secret], ["NEXT_PUBLIC_TURNSTILE_SITE_KEY", site], ["SANDBOX", sandbox]] as const) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  };
  test.afterEach(() => set(saved.secret, saved.site, saved.sandbox));
  test("it is on only when both keys are set, and never in the practice shop", () => {
    set("secret", "site");
    expect(orderCheckSiteKey()).toBe("site");
    set("secret", undefined);
    expect(orderCheckSiteKey()).toBe("");
    set(undefined, "site");
    expect(orderCheckSiteKey()).toBe("");
    set("secret", "site", "1");
    expect(orderCheckSiteKey()).toBe("");
  });
  test("no answer is refused; a missing key lets everyone through", async () => {
    set("secret", "site");
    expect(await verifyTurnstileToken("", "1.1.1.1", { whenUnreachable: true })).toBe(false);
    set(undefined, undefined);
    expect(await verifyTurnstileToken("", "1.1.1.1")).toBe(true);
  });
});
