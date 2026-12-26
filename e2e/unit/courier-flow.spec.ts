import { randomUUID } from "node:crypto";
import { expect, test } from "@playwright/test";
import { confirmParcelCancelled, syncCourierStatuses } from "../../lib/courier";
import { ensureDefaultSize } from "../../lib/default-size";
import { importOne } from "../../lib/import/import-product";
import { cancelOrder, moveOrder } from "../../lib/order-actions";
import { hideLongSoldOut } from "../../lib/soldout-cleanup";
import { startUnitDb } from "../support/unit-db";

// Courier rules on a fresh local database, with a pretend TCS (no request leaves the computer).
let unit: ReturnType<typeof startUnitDb>;
const realFetch = globalThis.fetch;
const tcs = { status: new Map<string, string | null | "error">(), refuseCancel: false, asked: [] as string[] };
const product = randomUUID();
const variant = randomUUID();
const one = <T = Record<string, unknown>>(query: string, ...values: unknown[]) => unit.raw.prepare(query).get(...values) as T;
type Row = { order_status: string; payment_status: string; courier_tracking_number: string | null; courier_status: string | null; courier_auto_error: string | null; courier_synced_at: number | null };
const orderRow = (id: string) => one<Row>("select * from orders where id = ?", id);
const reserved = () => one<{ r: number }>("select reserved_quantity as r from product_variants where id = ?", variant).r;
const notes = (id: string) => (unit.raw.prepare("select note from order_status_history where order_id = ? order by rowid").all(id) as Array<{ note: string | null }>).map((row) => row.note);

function order(over: Record<string, unknown> = {}): string {
  const id = randomUUID();
  const row = { id, order_number: `U-${id.slice(0, 8)}`, customer_name: "Test", customer_phone: "+923001234567", city: "Lahore", province: "Punjab", address: "Street 1", subtotal: 1000, total: 1000, payment_method: "cod", order_status: "packed", courier_tracking_number: `CN${id.slice(0, 8)}`, courier_status: "Booked", courier_booked_at: Date.now(), ...over };
  unit.raw.prepare(`insert into orders (${Object.keys(row).join(", ")}) values (${Object.keys(row).map(() => "?").join(", ")})`).run(...Object.values(row));
  unit.raw.prepare("insert into order_items (id, order_id, product_id, variant_id, product_name, variant_name, sku, unit_price, quantity, line_total) values (?, ?, ?, ?, 'Shirt', 'M', 'U-M', 1000, 1, 1000)").run(randomUUID(), id, product, variant);
  unit.raw.prepare("insert into inventory_movements (id, variant_id, type, quantity, reason, reference_type, reference_id, actor_email) values (?, ?, 'reservation', 1, 'order', 'order', ?, 'customer')").run(randomUUID(), variant, id);
  unit.raw.prepare("update product_variants set reserved_quantity = reserved_quantity + 1 where id = ?").run(variant);
  return id;
}
const cn = (id: string) => orderRow(id).courier_tracking_number!;

test.describe.configure({ mode: "serial" });
test.beforeAll(() => {
  unit = startUnitDb();
  Object.assign(process.env, { TCS_USERNAME: "u", TCS_PASSWORD: "p", TCS_ACCOUNT_NO: "1", TCS_COST_CENTER_CODE: "1", TCS_BASE_URL: "http://tcs.test" });
  const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.host !== "tcs.test") throw new Error(`unexpected request to ${url.host}`);
    if (url.pathname.endsWith("/token")) return json({ accesstoken: "t" });
    if (url.pathname.endsWith("/cancel")) return tcs.refuseCancel ? json({ message: "FAILURE: shipment already picked up", status: false }) : json({ message: "SUCCESS", status: true, sent: Boolean(init) });
    const number = url.searchParams.get("consignee")!;
    tcs.asked.push(number);
    const status = tcs.status.get(number);
    if (status === "error") return new Response("{}", { status: 500 });
    return json(status ? { message: "SUCCESS", checkpoints: [{ status, datetime: "now" }] } : { message: "FAIL" });
  }) as typeof fetch;
});
test.beforeEach(() => {
  const { raw } = unit;
  for (const table of ["refund_requests", "payment_proofs", "order_idempotency_keys", "discount_redemptions", "inventory_movements", "order_items", "order_status_history", "orders", "product_variants", "products", "categories", "admin_audit_log"]) raw.prepare(`delete from ${table}`).run();
  const category = randomUUID();
  raw.prepare("insert into categories (id, name, slug) values (?, 'Shirts', 'unit-shirts')").run(category);
  raw.prepare("insert into products (id, category_id, name, slug, type_label, status) values (?, ?, 'Shirt', 'unit-shirt', 'Shirt', 'published')").run(product, category);
  raw.prepare("insert into product_variants (id, product_id, name, sku, color, size, price, stock_quantity, is_default) values (?, ?, 'M', 'U-M', 'Blue', 'M', 1000, 10, 1)").run(variant, product);
  tcs.status.clear();
  tcs.refuseCancel = false;
  tcs.asked = [];
});
test.afterAll(() => {
  globalThis.fetch = realFetch;
  unit.stop();
});

test("a failed delivery is not a delivery: nothing is paid and no stock leaves", async () => {
  for (const text of ["Delivery Unsuccessful", "Could not be delivered", "Arrived at Delivery Facility"]) {
    const id = order();
    tcs.status.set(cn(id), text);
    await syncCourierStatuses({ orderId: id });
    expect(orderRow(id), text).toMatchObject({ order_status: "shipped", payment_status: "pending", courier_status: text });
  }
  const id = order();
  tcs.status.set(cn(id), "Shipment Delivered");
  await syncCourierStatuses({ orderId: id });
  expect(orderRow(id)).toMatchObject({ order_status: "delivered", payment_status: "paid" });
});

test("an unknown text changes nothing and is told to the owner once", async () => {
  const id = order();
  tcs.status.set(cn(id), "Scheduled for delivery");
  await syncCourierStatuses({ orderId: id });
  await syncCourierStatuses({ orderId: id });
  expect(orderRow(id).order_status).toBe("packed");
  expect(notes(id)).toEqual([expect.stringContaining("“Scheduled for delivery”")]);
  expect(one<{ n: number }>("select count(*) as n from admin_audit_log where action = 'order.tcs_unknown_status'").n).toBe(1);
});

test("a returning parcel keeps its stock held until the owner has it back; “delivered” to us is no sale", async () => {
  const id = order({ payment_method: "bank_deposit", payment_status: "paid" });
  tcs.status.set(cn(id), "Return to Shipper");
  await syncCourierStatuses({ orderId: id });
  tcs.status.set(cn(id), "Delivered");
  await syncCourierStatuses({ orderId: id });
  await syncCourierStatuses({ orderId: id });
  expect(orderRow(id).order_status).toBe("shipped");
  expect(reserved()).toBe(1);
  expect(one<{ n: number }>("select count(*) as n from refund_requests").n).toBe(0);
  expect((await moveOrder(id, "returned", "owner@example.com")).ok).toBe(true);
  expect(reserved()).toBe(0);
  expect(one<{ n: number }>("select count(*) as n from refund_requests").n).toBe(1);
});

test("parcels TCS can not find do not block the queue", async () => {
  const stuck = Array.from({ length: 30 }, () => order());
  for (const id of stuck) tcs.status.set(cn(id), "error");
  const waiting = order({ courier_synced_at: Date.now() - 3600_000 });
  tcs.status.set(cn(waiting), "Shipment Picked Up");
  const log = console.error;
  console.error = () => undefined; // each failed lookup is written to the log
  expect(await syncCourierStatuses()).toMatchObject({ checked: 30, failed: 30 });
  await syncCourierStatuses();
  console.error = log;
  expect(orderRow(waiting).order_status).toBe("shipped");
});

test("cancelling: when TCS refuses, the number stays and the owner is told; once cancelled by hand it comes off", async () => {
  tcs.refuseCancel = true;
  const id = order();
  const number = cn(id);
  const result = await cancelOrder(id, { kind: "customer" }, "changed_mind");
  expect(result).toMatchObject({ ok: true, courierWarning: expect.stringContaining(number) });
  expect(orderRow(id)).toMatchObject({ order_status: "cancelled", courier_tracking_number: number, courier_status: "Cancel this parcel at TCS", courier_auto_error: expect.stringContaining(number) });
  expect(reserved()).toBe(0);
  expect((await confirmParcelCancelled(id, "owner@example.com")).ok).toBe(true);
  expect(orderRow(id)).toMatchObject({ courier_tracking_number: null, courier_auto_error: null });
  expect((await confirmParcelCancelled(id, "owner@example.com")).ok).toBe(false);
  tcs.refuseCancel = false;
  const easy = order();
  expect(await cancelOrder(easy, { kind: "customer" }, "changed_mind")).toMatchObject({ ok: true, courierWarning: undefined });
  expect(orderRow(easy).courier_tracking_number).toBeNull();
});

test("a product never loses its default size", async () => {
  const add = (id: string, over: { status?: string; stock?: number }) => unit.raw.prepare("insert into product_variants (id, product_id, name, sku, color, size, price, stock_quantity, is_default, status, created_at) values (?, ?, ?, ?, 'Blue', ?, 1000, ?, 0, ?, ?)").run(id, product, id, id, id, over.stock ?? 5, over.status ?? "active", Date.now() + 1000);
  add("gone", { status: "archived" });
  add("large", {});
  unit.raw.prepare("update product_variants set status = 'archived' where id = ?").run(variant);
  await ensureDefaultSize(product);
  expect(unit.raw.prepare("select id from product_variants where is_default = 1").all()).toEqual([{ id: "large" }]);
});

test("bulk upload: the default size is there even when the first size could not be saved", async () => {
  const result = await importOne({ name: "New shirt", category: "Shirts", typeLabel: "Shirt", variants: [{ color: "Blue", size: "S", sku: "U-M", price: 1000, isDefault: true }, { color: "Blue", size: "L", sku: "NEW-L", price: 1000, isDefault: false }] } as never, 0);
  expect(result).toMatchObject({ success: true, variantErrors: [expect.stringContaining("U-M")] });
  expect(one("select sku from product_variants where is_default = 1 and product_id = ?", (result as { productId: string }).productId)).toEqual({ sku: "NEW-L" });
});

test("products without stock on purpose are not hidden as sold out", async () => {
  unit.raw.prepare("update product_variants set stock_quantity = 0, updated_at = 1000").run();
  unit.raw.prepare("update products set updated_at = 1000, coming_soon = 1").run();
  expect((await hideLongSoldOut()).hidden).toEqual([]);
  unit.raw.prepare("update products set coming_soon = 0, price_on_request = 1").run();
  expect((await hideLongSoldOut()).hidden).toEqual([]);
  unit.raw.prepare("update products set price_on_request = 0").run();
  expect((await hideLongSoldOut()).hidden).toHaveLength(1);
});
