// TCS booking + status sync, shared by the admin order screens and the scheduled job
// (app/api/cron/courier-sync). One place decides how an order is booked and what a courier status means,
// so a button click and the automation can never disagree.

import { isPracticeRequest } from "@/lib/practice-context";
import { and, eq, inArray, isNull, lt, ne, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { orderItems, orderStatusHistory, orders, paymentProofs, siteSettings } from "@/db/schema";
import { auditLogEntry } from "@/lib/admin/audit";
import { announceOrderEvent } from "@/lib/order-events";
import { CANCEL_AT_TCS, courierStage } from "@/lib/order-rules";
import { fulfillOrderReservation } from "@/lib/orders";
import { notifyAdmins } from "@/lib/push/notify";
import {
  TcsError,
  bookTcsParcel,
  cleanCnic,
  cancelTcsParcel,
  isRetryableTcsError,
  isTcsConfigured,
  toPkMobile,
  trackTcsParcel,
  type TcsShipper,
} from "@/lib/tcs";

type OrderRow = typeof orders.$inferSelect;

export const BOOKABLE_STATUSES = ["confirmed", "processing", "packed"];
const PENDING = "PENDING";
/** Courier status of a claim whose outcome is unknown: TCS may or may not have made the parcel. */
export const UNCONFIRMED = "UNCONFIRMED";
const STALE_CLAIM_MS = 2 * 60 * 1000;
const CHECK_ENVIO = "TCS gave no clear answer, so a parcel may or may not exist. Look in the TCS Envio portal for this order number: if the parcel is there, add its tracking number here; if not, press “TCS has no parcel”.";

/** True when the order is stuck between "asked TCS" and "know the answer": marked so, or claimed so long ago that the request cannot still be running. */
export function isBookingUncertain(order: { courierTrackingNumber: string | null; courierStatus: string | null; courierBookedAt: Date | null }): boolean {
  return order.courierTrackingNumber === PENDING && (order.courierStatus === UNCONFIRMED || !order.courierBookedAt || order.courierBookedAt.getTime() < Date.now() - STALE_CLAIM_MS);
}
const SYNC_MIN_INTERVAL_MS = 10 * 60 * 1000;
const SYNC_BATCH = 30;

export type BookOverrides = {
  customerPhone?: string;
  cityName?: string;
  address?: string;
  codAmount?: number;
  pieces?: number;
  weightKg?: number;
  fragile?: boolean;
  remarks?: string;
  /** The customer's CNIC, for the parcels TCS asks it for. */
  cnic?: string;
};

export type BookResult =
  | { ok: true; trackingNumber: string }
  | { ok: false; kind: "not_found" | "not_bookable" | "invalid" | "conflict" | "tcs" | "not_configured"; message: string; retryable: boolean };

const fail = (kind: Extract<BookResult, { ok: false }>["kind"], message: string, retryable = false): BookResult => ({ ok: false, kind, message, retryable });

export async function getShipper(): Promise<TcsShipper> {
  const [row] = await db.select().from(siteSettings).where(eq(siteSettings.id, "store")).limit(1);
  return {
    name: row?.tcsShipperName || "Nure Asmir",
    address: row?.tcsShipperAddress || "",
    cityName: row?.tcsShipperCityName || "Karachi",
    cityCode: row?.tcsShipperCityCode || "KHI",
    phone: row?.tcsShipperPhone || row?.supportPhone || "",
  };
}

/** Each piece weighs about half a kilo for TCS's purposes; TCS's own minimum is 0.5 kg. */
export function defaultWeightKg(pieces: number): number {
  return Math.max(0.5, Math.round(pieces * 0.5 * 2) / 2);
}

/** The cash the rider must collect: everything for cash on delivery, nothing once a bank payment was approved. */
export function codAmountFor(order: Pick<OrderRow, "paymentStatus" | "total">): number {
  return order.paymentStatus === "paid" ? 0 : order.total;
}

function tcsFailure(error: unknown): BookResult {
  if (error instanceof TcsError) return fail("tcs", error.message, isRetryableTcsError(error));
  console.error("TCS call failed", error);
  return fail("tcs", "Something went wrong talking to TCS.", true);
}

/**
 * Books one order with TCS and stores the consignment (CN) number. Everything that can be validated
 * without side effects is checked first, so a rejected request never leaves an order half-booked. The
 * order is claimed before TCS is called, so two clicks (or two admins) can never create two parcels.
 */
export async function bookOrderWithTcs(orderId: string, actorEmail: string, overrides: BookOverrides = {}): Promise<BookResult> {
  if (!isTcsConfigured()) return fail("not_configured", "TCS is not connected yet. Add the TCS details in Settings, or book on the TCS website and save the tracking number here.");
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!order) return fail("not_found", "Order not found.");
  if (!BOOKABLE_STATUSES.includes(order.orderStatus)) {
    return fail("not_bookable", `A "${order.orderStatus.replaceAll("_", " ")}" order can't be booked with TCS. Confirm it first.`);
  }
  if (order.courierTrackingNumber && order.courierTrackingNumber !== PENDING) return fail("conflict", "This order already has a TCS tracking number.");
  if (isBookingUncertain(order)) return fail("conflict", CHECK_ENVIO);
  if (order.isInternational) return fail("not_bookable", "This order goes outside Pakistan: ship it yourself, then add the courier name and tracking number by hand.");
  if (order.paymentMethod === "bank_deposit" && order.paymentStatus !== "paid") {
    // Booking now would tell the rider to collect money the customer may already have sent.
    const [waiting] = await db.select({ id: paymentProofs.id }).from(paymentProofs).where(and(eq(paymentProofs.orderId, orderId), eq(paymentProofs.status, "pending"))).limit(1);
    if (waiting) return fail("not_bookable", "The customer sent a payment receipt that nobody has checked yet. Approve or reject it first, then book the parcel.");
  }

  const phone = toPkMobile(overrides.customerPhone || order.customerPhone);
  if (!phone) return fail("invalid", "TCS needs a valid mobile number like 03001234567. Please correct the customer's phone number.");
  const cityName = (overrides.cityName || order.city).trim();
  if (cityName.length < 3) return fail("invalid", "Please enter the customer's city.");
  const address = (overrides.address || order.address).trim();
  if (address.length < 3) return fail("invalid", "Please enter the customer's address.");
  const cnic = overrides.cnic?.trim() ? cleanCnic(overrides.cnic) : null;
  if (overrides.cnic?.trim() && !cnic) return fail("invalid", "The CNIC must be 13 digits (dashes and spaces are fine).");

  const lines = await db.select().from(orderItems).where(eq(orderItems.orderId, orderId));
  const pieces = overrides.pieces ?? (lines.reduce((sum, line) => sum + line.quantity, 0) || 1);
  const codAmount = overrides.codAmount ?? codAmountFor(order);
  if (codAmount > 250_000) return fail("invalid", "TCS cannot collect more than PKR 250,000 on one parcel. Split the order or ask for a bank transfer.");

  const now = new Date();
  const claimed = await db
    .update(orders)
    .set({ courierTrackingNumber: PENDING, courierBookedAt: now })
    // still bookable at the moment of claiming (it may have been cancelled since it was read), and nobody else's claim is ever taken over
    .where(and(eq(orders.id, orderId), inArray(orders.orderStatus, BOOKABLE_STATUSES), isNull(orders.courierTrackingNumber)))
    .returning({ id: orders.id });
  if (claimed.length === 0) return fail("conflict", "This order is already being booked, or already booked.");

  let trackingNumber: string;
  try {
    ({ consignmentNo: trackingNumber } = await bookTcsParcel({
      shipper: await getShipper(),
      referenceNo: order.orderNumber,
      consignee: { name: order.customerName, phone, email: order.customerEmail, address, cityName, landmark: order.deliveryNotes, cnic },
      codAmount,
      pieces,
      weightKg: overrides.weightKg ?? defaultWeightKg(pieces),
      fragile: overrides.fragile,
      remarks: overrides.remarks ?? [`Order ${order.orderNumber}`, order.notes, order.deliveryNotes].filter(Boolean).join(" — "),
      items: lines.map((line) => ({ productName: line.productName, variantName: line.variantName, quantity: line.quantity, unitPrice: line.unitPrice })),
    }));
  } catch (error) {
    // An error that is not a clear answer from TCS (including an unexpected one) keeps the claim: asking again could make a second parcel.
    if (!(error instanceof TcsError) || error.uncertain) {
      console.error("TCS booking outcome unknown", order.orderNumber, error);
      await db.update(orders).set({ courierStatus: UNCONFIRMED, courierAutoError: CHECK_ENVIO }).where(and(eq(orders.id, orderId), eq(orders.courierTrackingNumber, PENDING)));
      await db.insert(orderStatusHistory).values({ orderId, fromStatus: order.orderStatus, toStatus: order.orderStatus, note: "TCS booking sent but not confirmed: check Envio", actorEmail });
      return fail("conflict", CHECK_ENVIO);
    }
    // Only our own claim is cleared.
    await db.update(orders).set({ courierTrackingNumber: null, courierBookedAt: null }).where(and(eq(orders.id, orderId), eq(orders.courierTrackingNumber, PENDING)));
    return tcsFailure(error);
  }

  const [kept] = await db
    .update(orders)
    .set({ courierName: "TCS", courierTrackingNumber: trackingNumber, courierBookedAt: new Date(), courierStatus: "Booked", courierSyncedAt: new Date(), courierAutoError: null })
    .where(and(eq(orders.id, orderId), eq(orders.courierTrackingNumber, PENDING), inArray(orders.orderStatus, BOOKABLE_STATUSES)))
    .returning({ id: orders.id });
  if (!kept) return withdrawLateBooking(orderId, trackingNumber, actorEmail);
  // The parcel is booked the moment the tracking number is saved: tell the customer and the owner right away, so a later failure while
  // writing the history can not leave an already-booked order unannounced.
  announceOrderEvent(orderId, "booked", "admin", trackingNumber);
  await db.insert(orderStatusHistory).values({
    orderId,
    fromStatus: order.orderStatus,
    toStatus: order.orderStatus,
    note: `Booked with TCS — tracking ${trackingNumber} (rider collects PKR ${codAmount.toLocaleString("en-PK")})`,
    actorEmail,
  });
  await auditLogEntry({ actorEmail, action: "order.tcs_book", entityType: "order", entityId: orderId, detail: { trackingNumber, cityName, codAmount } });
  return { ok: true, trackingNumber };
}

/** TCS made the parcel but the order changed while we waited (usually cancelled): take the parcel back. If TCS does not confirm that,
 * the number is kept on the order with a plain warning, so it is never lost. */
async function withdrawLateBooking(orderId: string, trackingNumber: string, actorEmail: string): Promise<BookResult> {
  let cancelled = false;
  try {
    await cancelTcsParcel(trackingNumber);
    cancelled = true;
  } catch (error) {
    console.error("could not cancel a parcel booked for an order that changed", orderId, trackingNumber, error);
  }
  const warning = cancelled ? `The order changed while TCS was booking it, so parcel ${trackingNumber} was cancelled at TCS.` : `The order changed while TCS was booking it. TCS did NOT confirm cancelling parcel ${trackingNumber}: cancel it in the Envio portal.`;
  await db.update(orders).set(cancelled ? { courierTrackingNumber: null, courierBookedAt: null, courierStatus: null, courierAutoError: warning } : { courierTrackingNumber: trackingNumber, courierStatus: CANCEL_AT_TCS, courierAutoError: warning }).where(and(eq(orders.id, orderId), eq(orders.courierTrackingNumber, PENDING)));
  await db.insert(orderStatusHistory).values({ orderId, fromStatus: "cancelled", toStatus: "cancelled", note: warning, actorEmail });
  if (!cancelled) notifyAdmins({ title: "Cancel this parcel at TCS", body: warning.slice(0, 200), url: `/admin/orders/${orderId}`, tag: `tcs-cancel-${orderId}` });
  await auditLogEntry({ actorEmail, action: "order.tcs_withdrawn", entityType: "order", entityId: orderId, detail: { trackingNumber, cancelled } });
  return fail("conflict", warning);
}

/** The owner looked in Envio and TCS has no parcel for an unconfirmed booking: allow booking again. */
export async function releaseUnconfirmedBooking(orderId: string, actorEmail: string): Promise<BookResult> {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!order) return fail("not_found", "Order not found.");
  if (!isBookingUncertain(order)) return fail("conflict", "There is no unconfirmed booking on this order (it may still be running: wait two minutes).");
  const [released] = await db.update(orders).set({ courierTrackingNumber: null, courierBookedAt: null, courierStatus: null, courierAutoError: null }).where(and(eq(orders.id, orderId), eq(orders.courierTrackingNumber, PENDING))).returning({ id: orders.id });
  if (!released) return fail("conflict", "This order changed just now – refresh and try again.");
  await db.insert(orderStatusHistory).values({ orderId, fromStatus: order.orderStatus, toStatus: order.orderStatus, note: "Checked in Envio: TCS has no parcel, booking allowed again", actorEmail });
  await auditLogEntry({ actorEmail, action: "order.tcs_unconfirmed_released", entityType: "order", entityId: orderId, detail: {} });
  return { ok: true, trackingNumber: "" };
}

/** The owner booked the parcel on the TCS website (or by phone) and types the tracking number in here. */
export async function saveManualTracking(orderId: string, trackingNumber: string, actorEmail: string, courier?: string): Promise<BookResult> {
  const cn = trackingNumber.replace(/\s+/g, "");
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!order) return fail("not_found", "Order not found.");
  // Other couriers use longer numbers than TCS does.
  if (order.isInternational) {
    if (!/^[A-Za-z0-9-]{6,40}$/.test(cn)) return fail("invalid", "A tracking number is 6 to 40 letters, digits or dashes.");
  } else if (!/^[A-Za-z0-9-]{6,24}$/.test(cn)) return fail("invalid", "That doesn't look like a TCS tracking number. It is usually 10–14 digits.");
  if (order.courierTrackingNumber === PENDING && !isBookingUncertain(order)) return fail("conflict", "This order is being booked right now. Wait two minutes, then refresh.");
  if (!BOOKABLE_STATUSES.includes(order.orderStatus)) return fail("not_bookable", "Confirm the order first, then add the tracking number.");
  // Only an overseas parcel can travel with another courier; a Pakistan order is always TCS.
  const courierName = order.isInternational ? (courier ?? "").trim().slice(0, 40) || "TCS" : "TCS";
  const [saved] = await db
    .update(orders)
    .set({ courierName, courierTrackingNumber: cn, courierBookedAt: new Date(), courierStatus: "Booked", courierSyncedAt: null, courierAutoError: null })
    // guarded on exactly what was read, so a booking that starts or finishes at this moment is never overwritten
    .where(and(eq(orders.id, orderId), inArray(orders.orderStatus, BOOKABLE_STATUSES), order.courierTrackingNumber ? eq(orders.courierTrackingNumber, order.courierTrackingNumber) : isNull(orders.courierTrackingNumber)))
    .returning({ id: orders.id });
  if (!saved) return fail("conflict", "This order changed just now – refresh and try again.");
  // The "booked" message to the customer names TCS, so it is not sent for a parcel travelling with another courier.
  if (courierName === "TCS") announceOrderEvent(orderId, "booked", "admin", cn); // right after the number is saved (see above); a corrected number is announced again
  await db.insert(orderStatusHistory).values({ orderId, fromStatus: order.orderStatus, toStatus: order.orderStatus, note: `${courierName} tracking number added by hand: ${cn}`, actorEmail });
  await auditLogEntry({ actorEmail, action: "order.tcs_manual", entityType: "order", entityId: orderId, detail: { trackingNumber: cn } });
  return { ok: true, trackingNumber: cn };
}

/**
 * Tells TCS to forget a booking that has not been collected yet and clears it from the order. Never throws:
 * `cancelled` says whether TCS confirmed; when it did not (TCS website booking, TCS down), the order is
 * still freed and the caller shows `warning` so the owner can also cancel it on the TCS website.
 */
export async function releaseCourierBooking(order: Pick<OrderRow, "id" | "orderNumber" | "courierTrackingNumber"> & { isInternational?: boolean; courierStatus?: string | null; courierBookedAt?: Date | null }, actorEmail: string): Promise<{ had: boolean; cancelled: boolean; warning?: string }> {
  const cn = order.courierTrackingNumber;
  if (!cn) return { had: false, cancelled: false };
  if (cn === PENDING) {
    // Still running: when TCS answers, the booking sees the order is cancelled and takes the parcel back. Unknown outcome: only the owner can check.
    const unknown = isBookingUncertain({ courierTrackingNumber: cn, courierStatus: order.courierStatus ?? null, courierBookedAt: order.courierBookedAt ?? null });
    return { had: true, cancelled: false, warning: unknown ? `TCS may have a parcel for order ${order.orderNumber} (the booking was never confirmed). Check the Envio portal and cancel it there.` : `Order ${order.orderNumber} was being booked with TCS at this moment. The parcel will be cancelled automatically; open the order in two minutes to check.` };
  }
  let cancelled = false;
  let warning = "";
  if (order.isInternational) {
    warning = `This was an overseas parcel: please also cancel tracking number ${cn} with the courier.`;
  } else if (isTcsConfigured()) {
    try {
      await cancelTcsParcel(cn);
      cancelled = true;
    } catch (error) {
      warning = `TCS did not confirm the cancellation of ${cn} (${error instanceof Error ? error.message : "unknown error"}). Please also cancel it on the TCS website.`;
    }
  } else {
    warning = `Tracking number ${cn} was added by hand, so please also cancel it on the TCS website.`;
  }
  // The number is only taken off once the parcel is really cancelled: until then it is the one thing the owner needs to do it by hand.
  await db
    .update(orders)
    .set(cancelled ? { courierTrackingNumber: null, courierBookedAt: null, courierStatus: null, courierSyncedAt: null, courierAutoAttempts: 3, courierAutoError: null } : { courierStatus: CANCEL_AT_TCS, courierAutoAttempts: 3, courierAutoError: warning })
    .where(eq(orders.id, order.id));
  await db.insert(orderStatusHistory).values({
    orderId: order.id,
    fromStatus: "cancelled",
    toStatus: "cancelled",
    note: cancelled ? `TCS booking ${cn} cancelled` : warning,
    actorEmail,
  });
  return { had: true, cancelled, warning: cancelled ? undefined : warning };
}

/** The owner has cancelled the parcel of a cancelled order with the courier by hand: the number can come off the order. */
export async function confirmParcelCancelled(orderId: string, actorEmail: string): Promise<BookResult> {
  const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
  if (!order) return fail("not_found", "Order not found.");
  if (order.orderStatus !== "cancelled" || !order.courierTrackingNumber || (order.courierTrackingNumber === PENDING && !isBookingUncertain(order))) return fail("conflict", "There is no parcel left to cancel on this order.");
  const [done] = await db
    .update(orders)
    .set({ courierTrackingNumber: null, courierBookedAt: null, courierStatus: null, courierSyncedAt: null, courierAutoError: null })
    .where(and(eq(orders.id, orderId), eq(orders.orderStatus, "cancelled"), eq(orders.courierTrackingNumber, order.courierTrackingNumber)))
    .returning({ id: orders.id });
  if (!done) return fail("conflict", "This order changed just now – refresh and try again.");
  const cn = order.courierTrackingNumber === PENDING ? "(never confirmed)" : order.courierTrackingNumber;
  await db.insert(orderStatusHistory).values({ orderId, fromStatus: "cancelled", toStatus: "cancelled", note: `Parcel ${cn} cancelled with the courier by hand`, actorEmail });
  await auditLogEntry({ actorEmail, action: "order.parcel_cancelled_by_hand", entityType: "order", entityId: orderId, detail: { trackingNumber: cn } });
  return { ok: true, trackingNumber: "" };
}

/** Moves an order forward because TCS (or the owner, pressing "TCS has collected it") says so. Forward-only
 * and guarded on the status we read, so it can never undo or race another change. */
export async function applyCourierTransition(order: OrderRow, target: "shipped" | "delivered", note: string, actor: string): Promise<boolean> {
  const allowedFrom = target === "shipped" ? ["confirmed", "processing", "packed"] : ["confirmed", "processing", "packed", "shipped"];
  if (!allowedFrom.includes(order.orderStatus)) return false;

  const now = new Date();
  const [moved] = await db
    .update(orders)
    .set({
      orderStatus: target,
      updatedAt: now,
      ...(target === "shipped" || !order.handedOverAt ? { handedOverAt: order.handedOverAt ?? now } : {}),
      // Cash on delivery is paid at the door.
      ...(target === "delivered" && order.paymentStatus === "pending" ? { paymentStatus: "paid" } : {}),
    })
    .where(and(eq(orders.id, order.id), eq(orders.orderStatus, order.orderStatus)))
    .returning({ id: orders.id });
  if (!moved) return false;

  await db.insert(orderStatusHistory).values({ orderId: order.id, fromStatus: order.orderStatus, toStatus: target, note, actorEmail: actor });
  if (target === "delivered") await fulfillOrderReservation(order.id, actor);
  announceOrderEvent(order.id, target, actor === "system" ? "system" : "admin");
  await auditLogEntry({ actorEmail: actor, action: "order.courier_move", entityType: "order", entityId: order.id, detail: { from: order.orderStatus, to: target, note } });
  return true;
}

/** What the admin screen shows right after a confirmation: the parcel was booked, or why it was not. */
export type CourierNotice = { tone: "good" | "bad" | "info"; text: string };

/**
 * Books a freshly confirmed order with TCS when the owner has switched automatic booking on. "Booked" is only ever reported after TCS has
 * answered with a tracking number. Overseas orders are never sent. It never throws: a failed booking must not undo the confirmation, so the
 * reason is saved on the order (and returned) and the owner can fix it and press "Book with TCS".
 */
export async function autoBookOnConfirm(orderId: string, actorEmail: string): Promise<CourierNotice | null> {
  try {
    const [settings] = await db.select({ on: siteSettings.tcsAutoBook }).from(siteSettings).where(eq(siteSettings.id, "store")).limit(1);
    if (!settings?.on || isPracticeRequest()) return null;
    const [order] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
    if (!order || order.courierTrackingNumber) return null;
    if (order.isInternational) return { tone: "info", text: "Overseas order: not booked automatically. Ship it yourself and add the tracking number." };
    if (order.paymentMethod === "bank_deposit" && order.paymentStatus !== "paid") return { tone: "info", text: "Bank transfer not received yet: not booked with TCS automatically. Approve the receipt, then press “Book with TCS”." };
    const result = await bookOrderWithTcs(orderId, actorEmail);
    if (result.ok) return { tone: "good", text: `TCS booked ✓ Tracking number ${result.trackingNumber}` };
    if (result.kind === "conflict") {
      const [after] = await db.select().from(orders).where(eq(orders.id, orderId)).limit(1);
      // nothing to report when someone else is booking it right now; an unknown outcome or a withdrawn parcel must be said out loud
      return after && (isBookingUncertain(after) || after.courierAutoError) ? { tone: "bad", text: result.message } : null;
    }
    const reason = `Automatic TCS booking did not happen: ${result.message}`;
    await db.update(orders).set({ courierAutoError: reason.slice(0, 500) }).where(and(eq(orders.id, orderId), isNull(orders.courierTrackingNumber)));
    return { tone: "bad", text: `${reason} Fix it on the order and press “Book with TCS”.` };
  } catch (error) {
    console.error("automatic TCS booking failed", orderId, error);
    return { tone: "bad", text: "The order is confirmed, but automatic TCS booking failed. Open the order and press “Book with TCS”." };
  }
}

const RETURNED_TO_US = "Returned to us (TCS: delivered back)";

/** A returning parcel or an unknown status text: said once (when the text changes), written on the order and sent to the owner's devices. */
async function tellOwnerAboutStatus(order: OrderRow, text: string, stage: ReturnType<typeof courierStage>): Promise<void> {
  if (stage !== null && stage !== "returned") {
    if (text !== RETURNED_TO_US) return;
  }
  const returning = stage !== null;
  const note = returning ? `TCS is sending this parcel back (“${text}”). When it is in your hands, open the order and press “The parcel came back”.` : `TCS wrote a status we do not know: “${text}”. Nothing was changed; please check the parcel.`;
  const [fresh] = await db.select({ status: orders.orderStatus }).from(orders).where(eq(orders.id, order.id)).limit(1);
  const status = fresh?.status ?? order.orderStatus;
  await db.insert(orderStatusHistory).values({ orderId: order.id, fromStatus: status, toStatus: status, note, actorEmail: "system" });
  await auditLogEntry({ actorEmail: "system", action: returning ? "order.tcs_returning" : "order.tcs_unknown_status", entityType: "order", entityId: order.id, detail: { text, trackingNumber: order.courierTrackingNumber } });
  notifyAdmins({ title: returning ? "Parcel is coming back" : "Check a TCS parcel", body: `${order.orderNumber} — ${text}`.slice(0, 200), url: `/admin/orders/${order.id}`, tag: `tcs-status-${order.orderNumber}` });
}

export type SyncSummary = { checked: number; updated: number; moved: number; failed: number };

/**
 * Refreshes each booked parcel's status from TCS, the longest-unchecked first, and, where it means something for the order (TCS has it /
 * delivered), advances the order. A parcel that is coming back, and a status text we do not know, only alert the owner: the stock (and any
 * refund) of a return waits until the owner has the parcel in hand and says so. Per-order throttled unless `force` or an `orderId` is given, so
 * the 5-minute job stays cheap and a manual click always gets a fresh answer.
 */
export async function syncCourierStatuses(options: { orderId?: string; force?: boolean } = {}): Promise<SyncSummary> {
  const summary: SyncSummary = { checked: 0, updated: 0, moved: 0, failed: 0 };
  if (!isTcsConfigured()) return summary;
  const staleBefore = new Date(Date.now() - SYNC_MIN_INTERVAL_MS);
  const rows = await db
    .select()
    .from(orders)
    .where(
      and(
        inArray(orders.orderStatus, ["confirmed", "processing", "packed", "shipped"]),
        ne(orders.courierTrackingNumber, PENDING),
        sql`${orders.courierTrackingNumber} is not null`,
        eq(orders.isInternational, false), // overseas parcels are followed by hand, not through TCS
        options.orderId ? eq(orders.id, options.orderId) : options.force ? undefined : or(isNull(orders.courierSyncedAt), lt(orders.courierSyncedAt, staleBefore)),
      ),
    )
    .orderBy(sql`${orders.courierSyncedAt} asc nulls first`)
    .limit(SYNC_BATCH);

  summary.checked = rows.length;
  for (const row of rows) {
    try {
      const tracking = await trackTcsParcel(row.courierTrackingNumber as string);
      const wasReturning = courierStage(row.courierStatus) === "returned";
      const stage = courierStage(tracking.status);
      // After a return TCS also writes "Delivered" when the parcel reaches US: that is not a sale.
      const cameBack = wasReturning && stage === "delivered";
      const text = cameBack ? RETURNED_TO_US : (tracking.status ?? row.courierStatus ?? "Booked");
      await db.update(orders).set({ courierStatus: text, courierSyncedAt: new Date() }).where(eq(orders.id, row.id));
      summary.updated++;

      const target = cameBack ? null : stage === "delivered" ? "delivered" : stage === "handed_over" || stage === "out_for_delivery" || stage === "failed_attempt" || stage === "returned" ? "shipped" : null;
      if (target && (await applyCourierTransition(row, target, `TCS: ${text}`, "system"))) summary.moved++;
      if (text !== row.courierStatus) await tellOwnerAboutStatus(row, text, tracking.status ? stage : "booked");
    } catch (error) {
      summary.failed++;
      // A parcel TCS can not find goes to the back of the queue; otherwise a few of them would keep every other parcel from being checked.
      await db.update(orders).set({ courierSyncedAt: new Date() }).where(eq(orders.id, row.id)).catch(() => undefined);
      console.error("TCS sync failed for", row.orderNumber, error);
    }
  }
  return summary;
}
