// Tries automatic TCS booking against a throw-away local database and the local TCS stand-in (e2e/support/mock-tcs.mjs).
// Start the stand-in first, then: LOCAL_DB_PATH=<file> TCS_BASE_URL=http://127.0.0.1:4011 TCS_USERNAME=tcs-user TCS_PASSWORD=tcs-pass
// TCS_ACCOUNT_NO=TEST TCS_COST_CENTER_CODE=01 node ./node_modules/tsx/dist/cli.mjs scripts/check-tcs-auto.ts
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { orderItems, orders, siteSettings } from "@/db/schema";
import { resolveOrder, type Catalog } from "@/lib/admin-order-placement";
import { autoBookOnConfirm, bookOrderWithTcs, isBookingUncertain, releaseUnconfirmedBooking, saveManualTracking, syncCourierStatuses } from "@/lib/courier";
import { cancelOrder, moveOrder } from "@/lib/order-actions";

let failures = 0;
const check = (name: string, ok: boolean, detail?: unknown) => { console.log(`${ok ? "ok  " : "FAIL"} ${name}`); if (!ok) { failures++; if (detail !== undefined) console.log(JSON.stringify(detail)); } };
const bookings = async () => ((await (await fetch(`${process.env.TCS_BASE_URL}/__state`)).json()) as { bookings: Array<{ referenceno: string; cancelled: boolean }> }).bookings;
const parcels = async (ref: string) => (await bookings()).filter((b) => b.referenceno === ref);
const nextCreate = (plan: { mode: string; ms?: number }) => fetch(`${process.env.TCS_BASE_URL}/__next`, { method: "POST", body: JSON.stringify(plan) });

async function makeOrder(number: string, extra: Partial<typeof orders.$inferInsert> = {}) {
  const [row] = await db.insert(orders).values({
    orderNumber: number, customerName: "Test Buyer", customerPhone: "03001234567", city: "Lahore", province: "Punjab", address: "House 1, Street 2, Cantt",
    subtotal: 5000, deliveryCharge: 250, discount: 0, tax: 0, total: 5250, currency: "PKR", paymentMethod: "cod", paymentStatus: "pending", orderStatus: "pending_confirmation", ...extra,
  }).returning();
  await db.insert(orderItems).values({ orderId: row.id, productName: "Kurta", variantName: "M", sku: "K-M", unitPrice: 5000, quantity: 1, lineTotal: 5000 });
  return row.id;
}
const read = async (id: string) => (await db.select().from(orders).where(eq(orders.id, id)))[0];
const autoBooking = async (on: boolean) => {
  await db.insert(siteSettings).values({ id: "store", tcsAutoBook: on, tcsShipperCityName: "Lahore", tcsShipperCityCode: "LHE", tcsShipperPhone: "03001112222" }).onConflictDoUpdate({ target: siteSettings.id, set: { tcsAutoBook: on } });
};

async function main() {
  if (!process.env.LOCAL_DB_PATH || !/127\.0\.0\.1|localhost/.test(process.env.TCS_BASE_URL ?? "")) { console.error("Set LOCAL_DB_PATH and point TCS_BASE_URL at the local stand-in."); process.exit(2); }
  await fetch(`${process.env.TCS_BASE_URL}/__state`, { method: "DELETE" });

  await autoBooking(false);
  const manual = await makeOrder("T-OFF");
  const off = await moveOrder(manual, "confirmed", "tester@example.com");
  check("switch OFF: confirming books nothing and shows no notice", off.ok && !off.courierNotice && !(await read(manual)).courierTrackingNumber && (await bookings()).length === 0, off);
  const pressed = await bookOrderWithTcs(manual, "tester@example.com");
  check("switch OFF: the Book with TCS button still books it", pressed.ok && Boolean((await read(manual)).courierTrackingNumber), pressed);

  await autoBooking(true);
  const domestic = await makeOrder("T-ON");
  const on = await moveOrder(domestic, "confirmed", "tester@example.com");
  const booked = await read(domestic);
  check("switch ON: confirming books the order and says 'TCS booked' with the number", on.ok && on.courierNotice?.tone === "good" && on.courierNotice.text.includes(booked.courierTrackingNumber ?? "-") && /TCS booked/.test(on.courierNotice.text), on);
  check("exactly one parcel for it at TCS", (await bookings()).filter((b) => b.referenceno === "T-ON").length === 1, await bookings());
  const again = await autoBookOnConfirm(domestic, "tester@example.com");
  check("asking again never books a second parcel", again === null && (await bookings()).filter((b) => b.referenceno === "T-ON").length === 1, again);
  const twice = await moveOrder(domestic, "confirmed", "tester@example.com");
  check("confirming twice is refused and books nothing more", !twice.ok && (await bookings()).filter((b) => b.referenceno === "T-ON").length === 1, twice);

  const before = (await bookings()).length;
  const abroad = await makeOrder("T-ABROAD", { isInternational: true, customerPhone: "+971501234567", city: "Dubai", province: "UAE" });
  const intl = await moveOrder(abroad, "confirmed", "tester@example.com");
  check("overseas: confirmed, never booked, and the screen says why", intl.ok && intl.courierNotice?.tone === "info" && !(await read(abroad)).courierTrackingNumber && (await bookings()).length === before, intl);
  const forced = await bookOrderWithTcs(abroad, "tester@example.com");
  check("overseas: the Book with TCS action (also used by bulk booking) is refused", !forced.ok && /outside Pakistan/.test(forced.ok ? "" : forced.message) && (await bookings()).length === before, forced);
  const hand = await saveManualTracking(abroad, "DHL1234567890", "tester@example.com", "DHL");
  check("overseas: courier name and tracking number are saved by hand", hand.ok && (await read(abroad)).courierName === "DHL", hand);

  const bad = await makeOrder("T-BADPHONE", { customerPhone: "12345" });
  const failed = await moveOrder(bad, "confirmed", "tester@example.com");
  const badRow = await read(bad);
  check("a bad phone: the order stays confirmed, shows the reason, and saves it on the order", failed.ok && failed.courierNotice?.tone === "bad" && badRow.orderStatus === "confirmed" && !badRow.courierTrackingNumber && /mobile/.test(badRow.courierAutoError ?? ""), failed);

  const local = await saveManualTracking(bad, "779412326902", "tester@example.com", "DHL");
  check("a Pakistan order stays TCS even if another courier is sent", local.ok && (await read(bad)).courierName === "TCS" && !(await read(bad)).courierAutoError, local);

  const summary = await syncCourierStatuses({ force: true });
  check("the tracking check skips overseas parcels", (await read(abroad)).courierSyncedAt === null, summary);

  // TCS makes the parcel but the answer is lost: nothing may ask again until the owner has looked.
  await nextCreate({ mode: "lost" });
  const lost = await makeOrder("T-LOST");
  const lostMove = await moveOrder(lost, "confirmed", "tester@example.com");
  const lostRow = await read(lost);
  check("lost answer: the booking is kept as unconfirmed and the owner is told to check Envio", lostMove.ok && lostMove.courierNotice?.tone === "bad" && /Envio/.test(lostMove.courierNotice.text) && isBookingUncertain(lostRow), { lostMove, status: lostRow.courierStatus });
  const retry = await bookOrderWithTcs(lost, "tester@example.com");
  await autoBookOnConfirm(lost, "tester@example.com");
  await db.update(orders).set({ courierBookedAt: new Date(Date.now() - 60 * 60 * 1000), courierStatus: null }).where(eq(orders.id, lost));
  const staleRetry = await bookOrderWithTcs(lost, "tester@example.com");
  check("lost answer: no retry, automatic try or old claim makes a second parcel", !retry.ok && !staleRetry.ok && (await parcels("T-LOST")).length === 1, await parcels("T-LOST"));
  const freed = await releaseUnconfirmedBooking(lost, "tester@example.com");
  const rebooked = await bookOrderWithTcs(lost, "tester@example.com");
  check("after the owner says TCS has no parcel, it can be booked again", freed.ok && rebooked.ok, { freed, rebooked });

  await nextCreate({ mode: "lost" });
  const found = await makeOrder("T-FOUND", { orderStatus: "confirmed" });
  await bookOrderWithTcs(found, "tester@example.com");
  const typed = await saveManualTracking(found, "779412399999", "tester@example.com");
  check("the number found in Envio can be typed in on an unconfirmed booking", typed.ok && (await read(found)).courierTrackingNumber === "779412399999", typed);

  await nextCreate({ mode: "refuse" });
  const refused = await makeOrder("T-REFUSE", { orderStatus: "confirmed" });
  const no = await bookOrderWithTcs(refused, "tester@example.com");
  check("a clear refusal frees the order for another try", !no.ok && !(await read(refused)).courierTrackingNumber && (await bookOrderWithTcs(refused, "tester@example.com")).ok, no);

  // cancelled while TCS is still answering
  await nextCreate({ mode: "slow", ms: 2500 });
  const raced = await makeOrder("T-RACE", { orderStatus: "confirmed" });
  const booking = bookOrderWithTcs(raced, "tester@example.com");
  for (let i = 0; i < 200 && (await parcels("T-RACE")).length === 0; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  const tooSoon = await saveManualTracking(raced, "779412388888", "tester@example.com");
  const releaseTooSoon = await releaseUnconfirmedBooking(raced, "tester@example.com");
  check("while a booking is running, nothing can overwrite or release it", !tooSoon.ok && !releaseTooSoon.ok, { tooSoon, releaseTooSoon });
  const cancelled = await cancelOrder(raced, { kind: "admin", email: "tester@example.com" }, "customer_asked");
  const late = await booking;
  const racedRow = await read(raced);
  const racedParcels = await parcels("T-RACE");
  check("cancelled during booking: the late parcel is cancelled at TCS and no number is left on the order", cancelled.ok && /cancelled automatically/.test((cancelled.ok && cancelled.courierWarning) || "") && !late.ok && racedRow.orderStatus === "cancelled" && !racedRow.courierTrackingNumber && racedParcels.length === 1 && racedParcels[0].cancelled, { cancelled, late, racedParcels, t: racedRow.courierTrackingNumber });
  const afterCancel = await bookOrderWithTcs(raced, "tester@example.com");
  check("a cancelled order cannot be booked", !afterCancel.ok && (await parcels("T-RACE")).length === 1, afterCancel);

  // tracking numbers and overseas orders without a delivery area
  const longAbroad = await makeOrder("T-LONG", { orderStatus: "confirmed", isInternational: true });
  const longHome = await makeOrder("T-LONGPK", { orderStatus: "confirmed" });
  const longNumber = "9400111899223197428490123456";
  const longOk = await saveManualTracking(longAbroad, longNumber, "t@example.com", "USPS");
  const longNo = await saveManualTracking(longHome, longNumber, "t@example.com");
  check("a long courier number is accepted overseas and refused for a Pakistan order", longOk.ok && !longNo.ok, { longOk, longNo });
  const variant = { variantId: "00000000-0000-4000-8000-000000000001", productId: "p", productName: "Kurta", productSlug: "k", productStatus: "published", variantName: "M", sku: "K-M", price: 5000, variantStatus: "active", stockQuantity: 5, reservedQuantity: 0 };
  const noZones: Catalog = { zones: [], freeDeliveryThreshold: 0, deliveryMode: "zones", flatDeliveryCharge: 0, variantsBySku: new Map(), variantsById: new Map([[variant.variantId, variant]]) };
  const draft = { customerName: "Buyer", customerPhone: "+971501234567", city: "Dubai", province: "UAE", address: "Street 1, UAE", paymentMethod: "bank_deposit", items: [{ variantId: variant.variantId, quantity: 1 }] };
  const abroadPlan = resolveOrder({ ...draft, international: true, deliveryCharge: 3000 }, noZones);
  const homePlan = resolveOrder(draft, noZones);
  check("overseas order needs no delivery area and promises no date; a Pakistan order still needs one", abroadPlan.ok && abroadPlan.plan.zone === null && abroadPlan.plan.estimatedDeliveryDate === null && abroadPlan.plan.total === 8000 && !homePlan.ok, { abroadPlan, homePlan });

  console.log(failures ? `${failures} failed` : "all passed");
  process.exit(failures ? 1 : 0);
}
main().catch((error) => { console.error(error); process.exit(1); });
