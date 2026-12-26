import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { POST as post } from "../../app/api/orders/route";
import { cancelOrder } from "../../lib/order-actions";
import { expireReservations } from "../../lib/orders";
import { reviewPaymentProof } from "../../lib/payment-proofs";
import { reviewRefund } from "../../lib/refunds";
import { startUnitDb } from "../support/unit-db";

// The real order route and the real rules around it, run against a fresh local database file (nothing is sent anywhere).
let unit: ReturnType<typeof startUnitDb>;
const id = { khi: randomUUID(), lhr: randomUUID(), rest: randomUUID(), category: randomUUID(), product: randomUUID(), variant: randomUUID(), coupon: randomUUID() };

const one = <T = Record<string, unknown>>(query: string, ...values: unknown[]) => unit.raw.prepare(query).get(...values) as T;
const count = (table: string) => one<{ n: number }>(`select count(*) as n from ${table}`).n;
const stock = () => one<{ stock_quantity: number; reserved_quantity: number }>("select stock_quantity, reserved_quantity from product_variants where id = ?", id.variant);
const uses = () => one<{ n: number }>("select redemption_count as n from discount_codes where id = ?", id.coupon).n;

let visitor = 0;
async function order(over: Record<string, unknown> = {}, key: string = randomUUID()) {
  const response = await post(
    new Request("http://localhost/api/orders", {
      method: "POST",
      headers: { "content-type": "application/json", "idempotency-key": key, "x-forwarded-for": `10.0.0.${++visitor}` },
      body: JSON.stringify({ customerName: "Test", customerPhone: `0300 ${String(1000000 + visitor)}`, city: "Lahore", province: "Punjab", address: "Street 1", zoneId: id.lhr, paymentMethod: "cod", items: [{ variantId: id.variant, quantity: 1 }], ...over }),
    }),
  );
  return { status: response.status, body: (await response.json()) as Record<string, never> & { error?: string; orderId: string; orderNumber: string; total: number } };
}

test.describe.configure({ mode: "serial" });
test.beforeAll(() => {
  unit = startUnitDb();
  const { raw } = unit;
  for (const table of ["refund_requests", "payment_proofs", "order_idempotency_keys", "discount_redemptions", "inventory_movements", "order_items", "order_status_history", "orders", "discount_codes", "product_variants", "products", "categories", "delivery_zones", "site_settings"]) raw.prepare(`delete from ${table}`).run();
  raw.prepare("insert into site_settings (id, bank_deposit_enabled, free_delivery_threshold, delivery_mode) values ('store', 1, 0, 'zones')").run();
  const zone = raw.prepare("insert into delivery_zones (id, name, cities, provinces, delivery_charge, sort_order) values (?, ?, ?, ?, ?, ?)");
  zone.run(id.khi, "Karachi", '["Karachi"]', '["Sindh"]', 300, 1);
  zone.run(id.lhr, "Lahore & Islamabad", '["Lahore","Islamabad"]', '["Punjab"]', 250, 2);
  zone.run(id.rest, "Rest of Pakistan", "[]", '["Punjab","Sindh","KPK"]', 350, 3);
  raw.prepare("insert into categories (id, name, slug) values (?, 'Shirts', 'unit-shirts')").run(id.category);
  raw.prepare("insert into products (id, category_id, name, slug, type_label, status) values (?, ?, 'Unit shirt', 'unit-shirt', 'Shirt', 'published')").run(id.product, id.category);
  raw.prepare("insert into discount_codes (id, code, type, value, max_redemptions) values (?, 'UNIT10', 'percentage', 10, 1)").run(id.coupon);
});
test.beforeEach(() => {
  const { raw } = unit;
  for (const table of ["refund_requests", "payment_proofs", "order_idempotency_keys", "discount_redemptions", "inventory_movements", "order_items", "order_status_history", "orders", "product_variants"]) raw.prepare(`delete from ${table}`).run();
  raw.prepare("update discount_codes set redemption_count = 0").run();
  raw.prepare("insert into product_variants (id, product_id, name, sku, color, size, price, stock_quantity) values (?, ?, 'Blue / M', 'UNIT-M', 'Blue', 'M', 4000, 10)").run(id.variant, id.product);
});
test.afterAll(() => unit.stop());

test("an order is saved whole: order, line, history, stock movement, coupon use and retry key", async () => {
  const key = randomUUID();
  const placed = await order({ couponCode: "unit10", expectedTotal: 3850 }, key);
  expect(placed.status, placed.body.error).toBe(201);
  expect(placed.body.total).toBe(4000 + 250 - 400);
  expect([count("orders"), count("order_items"), count("order_status_history"), count("inventory_movements"), count("discount_redemptions")]).toEqual([1, 1, 1, 1, 1]);
  expect(stock().reserved_quantity).toBe(1);
  expect(uses()).toBe(1);
  expect(one("select customer_phone as p from orders")).toEqual({ p: expect.stringMatching(/^\+92300\d{7}$/) });
  expect(one("select order_id as o from order_idempotency_keys where key = ?", key)).toEqual({ o: placed.body.orderId });
  // nothing was really sent, so nothing is claimed
  expect((placed.body as unknown as { sent: unknown }).sent).toEqual({ email: false, whatsapp: false });
  // the same button press again gives the same order
  const again = await order({ couponCode: "unit10" }, key);
  expect(again.status).toBe(200);
  expect(again.body.orderNumber).toBe(placed.body.orderNumber);
  expect(count("orders")).toBe(1);
});

test("a failure half-way leaves nothing behind, and the retry makes exactly one order", async () => {
  const key = randomUUID();
  unit.raw.exec("create trigger unit_fail before insert on inventory_movements when new.type = 'reservation' begin select raise(abort, 'disk trouble'); end");
  const failed = await order({ couponCode: "UNIT10" }, key);
  unit.raw.exec("drop trigger unit_fail");
  expect(failed.status).toBe(500);
  expect([count("orders"), count("order_items"), count("order_status_history"), count("inventory_movements"), count("discount_redemptions"), count("order_idempotency_keys")]).toEqual([0, 0, 0, 0, 0, 0]);
  expect(stock().reserved_quantity).toBe(0);
  expect(uses()).toBe(0); // the only use of the coupon was given back
  expect((await order({ couponCode: "UNIT10" }, key)).status).toBe(201);
  expect(count("orders")).toBe(1);
});

test("a price that changed since the page was opened is shown before anything is ordered", async () => {
  const seen = await order({ expectedTotal: 3250 });
  expect(seen.status).toBe(409);
  expect(seen.body).toMatchObject({ totalChanged: true, total: 4250, deliveryCharge: 250, prices: [{ variantId: id.variant, price: 4000 }] });
  expect([count("orders"), stock().reserved_quantity]).toEqual([0, 0]);
  expect((await order({ expectedTotal: 4250 })).status).toBe(201);
});

test("the delivery area must fit the address; a place no area covers is the shopper's own choice", async () => {
  expect((await order({ city: "Multan", zoneId: id.lhr })).body.error).toContain("Rest of Pakistan");
  expect((await order({ city: "Multan", zoneId: id.rest })).body.total).toBe(4350);
  expect((await order({ city: "G-11", province: "Islamabad Capital Territory", zoneId: id.lhr })).status).toBe(201);
  expect((await order({ city: "Springfield", province: "Nowhere", zoneId: id.khi })).status).toBe(201);
  expect((await order({ zoneId: randomUUID() })).status).toBe(400);
});

test("a wrong phone number or e-mail is refused, an order without e-mail is fine", async () => {
  expect((await order({ customerPhone: "0423 5761234" })).body.error).toContain("0300 1234567");
  expect((await order({ customerPhone: "", customerEmail: "ali@example.com" })).status).toBe(400);
  expect((await order({ customerEmail: "ali@gmail" })).status).toBe(400);
  expect((await order({ customerPhone: "0092 300 7654321" })).status).toBe(201);
});

test("a product without a price cannot be ordered", async () => {
  unit.raw.prepare("update product_variants set price = 0").run();
  expect((await order()).status).toBe(409);
});

test("one phone number can only have a few orders waiting, however it is typed", async () => {
  for (const phone of ["0300 5555555", "+92 300 5555555", "0092-300-5555555"]) expect((await order({ customerPhone: phone })).status, phone).toBe(201);
  expect((await order({ customerPhone: "03005555555" })).status).toBe(429);
  expect((await order({ customerPhone: "03005555556" })).status).toBe(201);
  unit.raw.prepare("update orders set order_status = 'confirmed' where customer_phone = '+923005555555'").run();
  expect((await order({ customerPhone: "03005555555" })).status).toBe(201);
});

test("cancelling or expiring an order gives its coupon use back, once", async () => {
  const first = await order({ couponCode: "UNIT10" });
  expect((await order({ couponCode: "UNIT10" })).status).toBe(400); // used up
  expect((await cancelOrder(first.body.orderId, { kind: "customer" }, "changed_mind")).ok).toBe(true);
  expect((await cancelOrder(first.body.orderId, { kind: "customer" }, "changed_mind")).ok).toBe(false);
  expect(uses()).toBe(0);
  expect((await order({ couponCode: "UNIT10" })).status).toBe(201);
  unit.raw.prepare("update orders set reservation_expires_at = 1000 where order_status = 'pending_confirmation'").run();
  await expireReservations();
  await expireReservations();
  expect([uses(), count("discount_redemptions"), stock().reserved_quantity]).toEqual([0, 0, 0]);
});

test.describe("bank transfer receipts", () => {
  const receipt = (orderId: string) => {
    const proof = randomUUID();
    unit.raw.prepare("insert into payment_proofs (id, order_id, r2_key, content_type, byte_size, status) values (?, ?, 'k', 'image/png', 1, 'pending')").run(proof, orderId);
    return proof;
  };
  const row = (orderId: string) => one<{ order_status: string; payment_status: string; reservation_expires_at: number }>("select order_status, payment_status, reservation_expires_at from orders where id = ?", orderId);

  test("an uploaded receipt stops the automatic cancelling until it is looked at; a wrong one starts the time again", async () => {
    const placed = await order({ paymentMethod: "bank_deposit" });
    const late = await order({ paymentMethod: "bank_deposit" });
    const proof = receipt(placed.body.orderId);
    unit.raw.prepare("update orders set reservation_expires_at = 1000").run();
    await expireReservations();
    expect(row(placed.body.orderId).order_status).toBe("pending_confirmation");
    expect(row(late.body.orderId).order_status).toBe("cancelled");
    await reviewPaymentProof(proof, "rejected", "owner@example.com");
    expect(row(placed.body.orderId).reservation_expires_at).toBeGreaterThan(Date.now() + 5 * 3600_000);
  });

  test("approving pays the order, taking the approval back unpays it", async () => {
    const placed = await order({ paymentMethod: "bank_deposit" });
    const proof = receipt(placed.body.orderId);
    await reviewPaymentProof(proof, "approved", "owner@example.com");
    expect(row(placed.body.orderId).payment_status).toBe("paid");
    await reviewPaymentProof(proof, "rejected", "owner@example.com");
    expect(row(placed.body.orderId).payment_status).toBe("pending");
    expect(await reviewPaymentProof(randomUUID(), "approved", "owner@example.com")).toBeNull();
  });

  test("approving the receipt of a cancelled order opens a refund; taking it back closes that refund", async () => {
    const placed = await order({ paymentMethod: "bank_deposit" });
    const proof = receipt(placed.body.orderId);
    unit.raw.prepare("update orders set order_status = 'cancelled' where id = ?").run(placed.body.orderId);
    const approved = await reviewPaymentProof(proof, "approved", "owner@example.com");
    expect(approved?.notice).toContain("refund");
    expect(one("select amount, status from refund_requests")).toEqual({ amount: placed.body.total, status: "requested" });
    await reviewPaymentProof(proof, "rejected", "owner@example.com");
    expect(count("refund_requests")).toBe(0);
  });

  test("a refund can never be marked as sent for more than was paid", async () => {
    const placed = await order({ paymentMethod: "bank_deposit" });
    const refund = randomUUID();
    unit.raw.prepare("insert into refund_requests (id, order_id, source, reason, amount, status) values (?, ?, 'customer', 'other', ?, 'approved')").run(refund, placed.body.orderId, placed.body.total);
    expect(await reviewRefund(refund, "owner@example.com", { action: "refunded", amount: placed.body.total + 1, reference: "REF" })).toMatchObject({ ok: false, status: 400 });
    expect(await reviewRefund(refund, "owner@example.com", { action: "refunded", amount: placed.body.total, reference: "REF" })).toMatchObject({ ok: true });
  });
});
