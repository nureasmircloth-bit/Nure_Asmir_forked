import { insidePakistan, matchZone } from "@/lib/geo";
import { toStoredMobile } from "@/lib/phone";
import { hasTooManyOpenOrders } from "@/lib/checkout/open-orders";
import { writeOrder } from "@/lib/checkout/order-write";
import { orderCheckSiteKey, verifyTurnstileToken } from "@/lib/turnstile";
import { isPracticeRequest } from "@/lib/practice-context";
import { computeDeliveryCharge, isDeliveryMode, isPaymentAllowed } from "@/lib/shop-rules";
import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import {
  deliveryZones,
  discountCodes,
  orders,
  productVariants,
  products,
  siteSettings,
} from "@/db/schema";
import { sendOrderEmails } from "@/lib/email/resend";
import { sendOrderConfirmationWhatsApp, toWhatsAppPhone } from "@/lib/whatsapp";
import { notifyAdmins } from "@/lib/push/notify";
import { applySales, loadFreshActiveSales } from "@/lib/sales";
import { checkStockAlerts } from "@/lib/stock-alerts";
import { runInBackground } from "@/lib/background";
import {
  claimIdempotencyKey,
  findOrderByIdempotencyKey,
  reclaimStaleIdempotencyKey,
  releaseIdempotencyKey,
} from "@/lib/idempotency";
import { isCheckoutRateLimited, requestIp } from "@/lib/auth/rate-limit";
import { expireReservations } from "@/lib/orders";
import { visitorCountry } from "@/lib/visitor-country";
import { checkCoupon, computeDiscountAmount } from "@/lib/coupons";

export const dynamic = "force-dynamic";

type CheckoutItem = { variantId: string; quantity: number };

type OrderLine = {
  variantId: string;
  productId: string;
  productName: string;
  variantName: string;
  sku: string;
  unitPrice: number;
  quantity: number;
  lineTotal: number;
};

type BankDetails = { name: string; accountTitle: string; accountNumber: string; iban: string };

type SiteSettingsRow = typeof siteSettings.$inferSelect;
type OrderRow = typeof orders.$inferSelect;

function generateOrderNumber(): string {
  const now = new Date();
  const stamp = `${String(now.getUTCFullYear()).slice(-2)}${String(now.getUTCMonth() + 1).padStart(2, "0")}${String(
    now.getUTCDate(),
  ).padStart(2, "0")}`;
  const random = Math.floor(Math.random() * 1_000_000)
    .toString()
    .padStart(6, "0");
  return `NA-${stamp}-${random}`;
}

function bankDetailsFrom(settings: SiteSettingsRow | undefined): BankDetails {
  return {
    name: settings?.bankName ?? "",
    accountTitle: settings?.bankAccountTitle ?? "",
    accountNumber: settings?.bankAccountNumber ?? "",
    iban: settings?.bankIban ?? "",
  };
}

async function loadSettings(): Promise<SiteSettingsRow | undefined> {
  const [settings] = await db.select().from(siteSettings).where(eq(siteSettings.id, "store")).limit(1);
  return settings;
}

function orderSummary(
  order: Pick<
    OrderRow,
    | "orderNumber"
    | "total"
    | "deliveryCharge"
    | "discount"
    | "reservationExpiresAt"
    | "paymentMethod"
    | "id"
    | "customerEmail"
    | "estimatedDeliveryDate"
  >,
  settings: SiteSettingsRow | undefined,
  /** What was really sent to the shopper, so the thank-you page never claims a message that did not go out. */
  sent: { email: boolean; whatsapp: boolean } = { email: false, whatsapp: false },
) {
  return {
    sent,
    ok: true,
    orderId: order.id,
    orderNumber: order.orderNumber,
    total: order.total,
    deliveryCharge: order.deliveryCharge,
    discount: order.discount,
    reservationExpiresAt: order.reservationExpiresAt ? order.reservationExpiresAt.toISOString() : null,
    paymentMethod: order.paymentMethod,
    whatsappNumber: settings?.whatsappNumber ?? "",
    bank: order.paymentMethod === "bank_deposit" ? bankDetailsFrom(settings) : undefined,
    // Both feed the Google Customer Reviews opt-in on the confirmation page (checkout/page.tsx) —
    // customerEmail is one of Google's required fields for it, so that widget simply doesn't render
    // when it's null (a phone-only order).
    customerEmail: order.customerEmail,
    estimatedDeliveryDate: order.estimatedDeliveryDate,
  };
}

/** Creates a checkout order after validation and stock reservation, reusing an existing order for the same idempotency key. */
export async function POST(request: Request) {
  const idempotencyKey = request.headers.get("Idempotency-Key")?.trim();
  if (!idempotencyKey) {
    return Response.json({ error: "Missing Idempotency-Key header." }, { status: 400 });
  }

  const existingOrder = await findOrderByIdempotencyKey(idempotencyKey);
  if (existingOrder) {
    const settings = await loadSettings();
    return Response.json(orderSummary(existingOrder, settings), { status: 200 });
  }

  const ip = requestIp(request);
  if (isCheckoutRateLimited(ip)) {
    return Response.json({ error: "Too many checkout attempts. Please wait a moment and try again." }, { status: 429 });
  }

  // Orders from outside Pakistan are arranged on WhatsApp (DHL, freight quoted per order), never through the website checkout.
  const country = visitorCountry(request.headers);
  if (country && country !== "PK") {
    return Response.json({ error: "Orders from outside Pakistan are arranged on WhatsApp. Please contact us there and we will quote the delivery.", international: true }, { status: 403 });
  }
  await expireReservations();

  let body: Record<string, unknown>;
  try {
    body = (await request.json()) as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Invalid request body." }, { status: 400 });
  }

  const customerName = String(body.customerName ?? "").trim();
  const customerPhone = toStoredMobile(String(body.customerPhone ?? ""));
  const customerEmail = String(body.customerEmail ?? "").trim().toLowerCase() || null;
  const city = String(body.city ?? "").trim();
  const province = String(body.province ?? "").trim();
  const address = String(body.address ?? "").trim();
  const zoneId = String(body.zoneId ?? "").trim();
  const paymentMethod = body.paymentMethod === "bank_deposit" ? "bank_deposit" : body.paymentMethod === "cod" ? "cod" : null;
  const notes = String(body.notes ?? "").trim() || null;
  // Optional pin from GPS / the map; a pin outside Pakistan (or junk) is simply ignored.
  const lat = Number(body.latitude);
  const lon = Number(body.longitude);
  const pin = body.latitude != null && body.longitude != null && insidePakistan(lat, lon) ? { lat: Math.round(lat * 1e6) / 1e6, lon: Math.round(lon * 1e6) / 1e6 } : null;
  const couponCode = String(body.couponCode ?? "").trim().toUpperCase() || null;
  const items: CheckoutItem[] = Array.isArray(body.items) ? (body.items as CheckoutItem[]) : [];
  // The total the shopper saw when pressing the button (pages opened before this existed do not send it).
  const expectedTotal = typeof body.expectedTotal === "number" && Number.isFinite(body.expectedTotal) ? body.expectedTotal : null;

  if (customerName.length > 120 || city.length > 80 || province.length > 80 || address.length > 400 || (notes?.length ?? 0) > 1000) {
    return Response.json({ error: "One of the fields is too long." }, { status: 400 });
  }
  if (!customerName || !city || !province || !address || !zoneId || !paymentMethod) {
    return Response.json({ error: "Complete all required details before placing the order." }, { status: 400 });
  }
  // The shop confirms every order by phone and TCS only delivers to a Pakistani mobile number, so the number is always needed.
  if (!customerPhone) {
    return Response.json({ error: "Enter a Pakistani mobile number like 0300 1234567, so we can confirm your order." }, { status: 400 });
  }
  if (customerEmail && (customerEmail.length > 200 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail))) {
    return Response.json({ error: "This e-mail address does not look right. Correct it or leave it empty." }, { status: 400 });
  }
  if (!items.length || items.length > 20) {
    return Response.json({ error: "Your bag must contain between 1 and 20 items." }, { status: 400 });
  }
  if (
    items.some(
      (item) => !item.variantId || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 10,
    )
  ) {
    return Response.json({ error: "The bag contains an invalid quantity." }, { status: 400 });
  }

  const variantIds = [...new Set(items.map((item) => item.variantId))];
  const variantRows = await db
    .select({
      variantId: productVariants.id,
      productId: productVariants.productId,
      variantName: productVariants.name,
      sku: productVariants.sku,
      price: productVariants.price,
      stockQuantity: productVariants.stockQuantity,
      reservedQuantity: productVariants.reservedQuantity,
      variantStatus: productVariants.status,
      productName: products.name,
      productStatus: products.status,
      priceOnRequest: products.priceOnRequest,
      comingSoon: products.comingSoon,
    })
    .from(productVariants)
    .innerJoin(products, eq(products.id, productVariants.productId))
    .where(inArray(productVariants.id, variantIds));

  const variantById = new Map(variantRows.map((row) => [row.variantId, row]));
  if (variantById.size !== variantIds.length) {
    return Response.json({ error: "One of the selected products is no longer available." }, { status: 409 });
  }

  // Price is decided here, on the server, from the sales that are active *right now* — what the
  // shopper's (possibly cached) page or cart showed is only a preview.
  const activeSales = await loadFreshActiveSales();
  let subtotal = 0;
  const lines: OrderLine[] = [];
  for (const item of items) {
    const variant = variantById.get(item.variantId);
    if (!variant) {
      return Response.json({ error: "One of the selected products is no longer available." }, { status: 409 });
    }
    if (variant.comingSoon) {
      return Response.json({ error: `${variant.productName} is coming soon and cannot be ordered yet.` }, { status: 409 });
    }
    if (variant.priceOnRequest) {
      return Response.json({ error: `${variant.productName} is priced on request. Please ask us for the price on WhatsApp.` }, { status: 409 });
    }
    const available = variant.stockQuantity - variant.reservedQuantity;
    if (variant.productStatus !== "published" || variant.variantStatus !== "active" || available < item.quantity) {
      return Response.json({ error: `${variant.productName} does not have enough available stock.` }, { status: 409 });
    }
    // A product saved without a price must never be given away.
    if (variant.price < 1) {
      return Response.json({ error: `${variant.productName} has no price yet. Please ask us for the price on WhatsApp.` }, { status: 409 });
    }
    const unitPrice = applySales(variant.price, variant.productId, activeSales)?.price ?? variant.price;
    const lineTotal = unitPrice * item.quantity;
    subtotal += lineTotal;
    lines.push({
      variantId: variant.variantId,
      productId: variant.productId,
      productName: variant.productName,
      variantName: variant.variantName,
      sku: variant.sku,
      unitPrice,
      quantity: item.quantity,
      lineTotal,
    });
  }

  const names = (value: unknown): string[] => (Array.isArray(value) ? value.filter((name): name is string => typeof name === "string") : []);
  const zoneRows = await db
    .select({ id: deliveryZones.id, name: deliveryZones.name, cities: deliveryZones.cities, provinces: deliveryZones.provinces, deliveryCharge: deliveryZones.deliveryCharge, estimatedDaysMax: deliveryZones.estimatedDaysMax })
    .from(deliveryZones)
    .where(eq(deliveryZones.active, true))
    .orderBy(asc(deliveryZones.sortOrder));
  const activeZones = zoneRows.map((row) => ({ ...row, cities: names(row.cities), provinces: names(row.provinces) }));
  const zone = activeZones.find((candidate) => candidate.id === zoneId);
  if (!zone) {
    return Response.json({ error: "Choose a valid delivery area." }, { status: 400 });
  }
  // The area follows from the address: an address in Quetta cannot be ordered at Karachi's delivery price. Only a place no area covers is the shopper's own choice.
  const rightZone = matchZone(activeZones, city, province);
  if (rightZone && rightZone.id !== zone.id) {
    return Response.json({ error: `${city} belongs to the delivery area “${rightZone.name}”. Please check your city and province, then place the order again.`, zoneId: rightZone.id }, { status: 400 });
  }
  // YYYY-MM-DD, matching the `date` column and what Google's Customer Reviews opt-in expects.
  const estimatedDeliveryDate = new Date(Date.now() + zone.estimatedDaysMax * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10);

  const settings = await loadSettings();
  // Bank transfer is only accepted while the owner has switched it on – a stale page or a hand-made request cannot sneak it in.
  if (!isPaymentAllowed(paymentMethod, settings?.bankDepositEnabled ?? false)) {
    return Response.json({ error: "Bank transfer is not available right now. Please choose cash on delivery." }, { status: 400 });
  }
  const deliveryCharge = computeDeliveryCharge({
    mode: isDeliveryMode(settings?.deliveryMode) ? settings.deliveryMode : "zones",
    subtotal,
    freeAbove: settings?.freeDeliveryThreshold ?? 10000,
    zoneCharge: zone.deliveryCharge,
    flatCharge: settings?.flatDeliveryCharge ?? 250,
  });

  let discount = 0;
  let appliedCouponId: string | null = null;
  if (couponCode) {
    const result = await checkCoupon(db, couponCode, subtotal);
    if (!result.ok) {
      return Response.json({ error: result.error }, { status: 400 });
    }
    discount = computeDiscountAmount(result.coupon, subtotal, deliveryCharge);
    appliedCouponId = result.coupon.id;
  }

  const total = subtotal + deliveryCharge - discount;
  // The page may have been open while a price, a sale, the delivery charge or the coupon changed: the shopper sees the new total before agreeing to it.
  if (expectedTotal !== null && expectedTotal !== total) {
    return Response.json(
      {
        error: `The total is now Rs. ${total.toLocaleString("en-PK")} (it was Rs. ${expectedTotal.toLocaleString("en-PK")}). Please check the order summary, then press “Place order” again.`,
        totalChanged: true,
        total,
        deliveryCharge,
        discount,
        prices: lines.map((line) => ({ variantId: line.variantId, price: line.unitPrice })),
      },
      { status: 409 },
    );
  }
  // An unconfirmed order holds stock for hours, so one number may only have a few waiting (the practice shop has no such limit).
  if (!isPracticeRequest() && (await hasTooManyOpenOrders(customerPhone))) {
    return Response.json({ error: "You already have several orders waiting for our confirmation call. Please wait for the call, or message us on WhatsApp." }, { status: 429 });
  }
  // Last, because the answer of the human check can be used only once: anything the shopper could still correct was reported above.
  if (orderCheckSiteKey() && !(await verifyTurnstileToken(typeof body.turnstileToken === "string" ? body.turnstileToken : null, ip, { whenUnreachable: true }))) {
    return Response.json({ error: "Please complete the “I am human” check above the button, then place the order again.", humanCheck: true }, { status: 400 });
  }
  const reservationHours = paymentMethod === "cod" ? settings?.codReservationHours ?? 6 : settings?.bankReservationHours ?? 6;
  const reservationExpiresAt = new Date(Date.now() + reservationHours * 60 * 60 * 1000);
  const orderId = randomUUID();
  const orderNumber = generateOrderNumber();

  // NOTE: the database is Cloudflare D1 (db/index.ts), which has no interactive `db.transaction()`.
  // Instead, each guarded UPDATE below carries a WHERE
  // condition that only succeeds if the precondition (enough stock, coupon still under its cap)
  // still holds, so a lost race is caught explicitly rather than relying on rollback. If a later
  // step fails after stock was already reserved, we compensate by releasing it manually.
  const reserved: Array<{ variantId: string; quantity: number }> = [];
  let couponTaken = false;
  async function releaseReservedStock(): Promise<void> {
    const now = new Date();
    if (couponTaken && appliedCouponId) {
      await db
        .update(discountCodes)
        .set({ redemptionCount: sql`max(0, ${discountCodes.redemptionCount} - 1)`, updatedAt: now })
        .where(eq(discountCodes.id, appliedCouponId))
        .catch((error) => console.error("Failed to give a coupon use back after a failed checkout", appliedCouponId, error));
    }
    for (const item of reserved) {
      try {
        await db
          .update(productVariants)
          .set({ reservedQuantity: sql`max(0, ${productVariants.reservedQuantity} - ${item.quantity})`, updatedAt: now })
          .where(eq(productVariants.id, item.variantId));
      } catch (releaseError) {
        console.error("Failed to release reserved stock after a failed checkout", item.variantId, releaseError);
      }
    }
  }

  // Claim the idempotency key right before the side-effecting work starts (stock reservation,
  // coupon redemption, the order write itself) — everything above this point is read-only
  // validation that's safe to redo on a genuine retry. See lib/idempotency.ts for why this closes
  // a real race: two requests carrying the same key could previously both pass a read-only
  // "does an order exist yet" check before either had written anything.
  let claimed = await claimIdempotencyKey(idempotencyKey);
  if (!claimed) {
    for (let attempt = 0; attempt < 5 && !claimed; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 300));
      const inFlightOrder = await findOrderByIdempotencyKey(idempotencyKey);
      if (inFlightOrder) {
        const settings = await loadSettings();
        return Response.json(orderSummary(inFlightOrder, settings), { status: 200 });
      }
      // Nothing attached yet after several checks — either still genuinely in flight (keep
      // waiting) or the original claimant crashed before it could attach an order or release the
      // key on failure. reclaimStaleIdempotencyKey only succeeds once the claim is old enough to
      // be considered abandoned, so this can't steal a key from a request that's still running.
      claimed = await reclaimStaleIdempotencyKey(idempotencyKey);
    }
    if (!claimed) {
      return Response.json(
        { error: "Your order is still being processed — please wait a moment and try again." },
        { status: 409 },
      );
    }
  }

  try {
    for (const line of lines) {
      const updated = await db
        .update(productVariants)
        .set({
          reservedQuantity: sql`${productVariants.reservedQuantity} + ${line.quantity}`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(productVariants.id, line.variantId),
            sql`${productVariants.stockQuantity} - ${productVariants.reservedQuantity} >= ${line.quantity}`,
          ),
        )
        .returning({ id: productVariants.id });

      if (updated.length === 0) {
        await releaseReservedStock();
        await releaseIdempotencyKey(idempotencyKey);
        return Response.json({ error: `${line.productName} does not have enough available stock.` }, { status: 409 });
      }
      reserved.push({ variantId: line.variantId, quantity: line.quantity });
    }

    if (appliedCouponId) {
      // Guarded the same way as stock: only consume a redemption if the coupon is still active and
      // (unlimited OR under its cap) right now, so two concurrent checkouts can never both slip
      // through past a coupon's maxRedemptions.
      const consumed = await db
        .update(discountCodes)
        .set({ redemptionCount: sql`${discountCodes.redemptionCount} + 1`, updatedAt: new Date() })
        .where(
          and(
            eq(discountCodes.id, appliedCouponId),
            eq(discountCodes.active, true),
            sql`(${discountCodes.maxRedemptions} IS NULL OR ${discountCodes.redemptionCount} < ${discountCodes.maxRedemptions})`,
          ),
        )
        .returning({ id: discountCodes.id });
      if (consumed.length === 0) {
        await releaseReservedStock();
        await releaseIdempotencyKey(idempotencyKey);
        return Response.json({ error: "This coupon is no longer available. Please remove it and try again." }, { status: 409 });
      }
      couponTaken = true;
    }

    // The order, its lines, its history, the coupon use and the retry key are saved together or not at all.
    await writeOrder({ idempotencyKey, lines, coupon: appliedCouponId ? { id: appliedCouponId, amount: discount } : null, order: {
      id: orderId,
      orderNumber,
      customerName,
      customerPhone,
      customerEmail,
      city,
      province,
      address,
      deliveryLatitude: pin?.lat ?? null,
      deliveryLongitude: pin?.lon ?? null,
      subtotal,
      deliveryCharge,
      discount,
      tax: 0,
      total,
      currency: "PKR",
      paymentMethod,
      paymentStatus: "pending",
      orderStatus: "pending_confirmation",
      reservationExpiresAt,
      notes,
      estimatedDeliveryDate,
    } });
  } catch (error) {
    await releaseReservedStock();
    await releaseIdempotencyKey(idempotencyKey);
    console.error("Order write failed", error);
    return Response.json({ error: "The order could not be placed. Please try again." }, { status: 500 });
  }


  runInBackground(checkStockAlerts(lines.map((line) => line.variantId)), "checkStockAlerts");

  notifyAdmins({
    title: `New order ${orderNumber}`,
    body: `${customerName.slice(0, 60)} · Rs. ${total.toLocaleString("en-PK")} · ${paymentMethod === "bank_deposit" ? "Bank deposit" : "Cash on delivery"}`,
    url: "/admin/orders",
  });

  const sent = { email: false, whatsapp: false };
  try {
    sent.email = await sendOrderEmails({
      toEmail: customerEmail ?? "",
      orderNumber,
      customerName,
      total,
      currency: "PKR",
      items: lines.map((line) => ({
        productName: line.productName,
        variantName: line.variantName,
        quantity: line.quantity,
        lineTotal: line.lineTotal,
      })),
      paymentMethod,
      bank: paymentMethod === "bank_deposit" ? bankDetailsFrom(settings) : undefined,
      whatsappNumber: settings?.whatsappNumber,
    });
  } catch (error) {
    console.error("sendOrderEmails failed", error);
  }

  try {
    const whatsappMessageId = await sendOrderConfirmationWhatsApp({
      toPhone: toWhatsAppPhone(customerPhone),
      customerName,
      orderNumber,
      total,
    });
    if (whatsappMessageId) {
      sent.whatsapp = true;
      await db.update(orders).set({ whatsappMessageId }).where(eq(orders.id, orderId));
    }
  } catch (error) {
    console.error("sendOrderConfirmationWhatsApp failed", error);
  }

  return Response.json(
    orderSummary(
      {
        id: orderId,
        orderNumber,
        total,
        deliveryCharge,
        discount,
        reservationExpiresAt,
        paymentMethod,
        customerEmail,
        estimatedDeliveryDate,
      },
      settings,
      sent,
    ),
    { status: 201 },
  );
}
