import { and, eq, lt, ne } from "drizzle-orm";
import { db } from "@/db";
import { orders, orderStatusHistory, paymentProofs, refundRequests, siteSettings } from "@/db/schema";
import { auditLogEntry } from "@/lib/admin/audit";
import { announceOrderEvent } from "@/lib/order-events";
import { createRefundIfPrepaid } from "@/lib/refunds";

/** The owner's decision about a bank-transfer receipt, with everything that follows from it on the order. Null when there is no such receipt. */
export async function reviewPaymentProof(id: string, status: "pending" | "approved" | "rejected", adminEmail: string, reviewNote?: string): Promise<{ proof: typeof paymentProofs.$inferSelect; notice?: string } | null> {
  const [proof] = await db.select().from(paymentProofs).where(eq(paymentProofs.id, id)).limit(1);
  if (!proof) return null;

  const [row] = await db
    .update(paymentProofs)
    .set({ status, reviewNote: reviewNote || null, reviewedBy: adminEmail, reviewedAt: new Date() })
    .where(eq(paymentProofs.id, id))
    .returning();

  const [order] = await db.select({ status: orders.orderStatus, booked: orders.courierTrackingNumber }).from(orders).where(eq(orders.id, proof.orderId)).limit(1);
  let notice: string | undefined;

  // Approving a bank-deposit receipt marks the order's payment as verified so the admin can proceed to confirm it.
  if (status === "approved") {
    const marked = await db
      .update(orders)
      .set({ paymentStatus: "paid", updatedAt: new Date() })
      .where(and(eq(orders.id, proof.orderId), ne(orders.paymentStatus, "paid")))
      .returning({ id: orders.id });
    // The money arrived for an order that is already off: it goes on the refund list instead of being forgotten.
    if (order?.status === "cancelled" || order?.status === "returned") {
      const refund = await createRefundIfPrepaid(proof.orderId, order.status);
      notice = refund ? `This order is ${order.status}, so a refund was added to your Refunds list.` : `This order is ${order.status}. Check the Refunds list.`;
    } else if (marked.length) announceOrderEvent(proof.orderId, "paid", "admin");
  } else if (proof.status === "approved") {
    // Taking an approval back also takes "paid" back, unless another receipt of this order is approved.
    const others = await db.select({ id: paymentProofs.id }).from(paymentProofs).where(and(eq(paymentProofs.orderId, proof.orderId), eq(paymentProofs.status, "approved"))).limit(1);
    if (!others.length) {
      const [undone] = await db
        .update(orders)
        .set({ paymentStatus: "pending", updatedAt: new Date() })
        .where(and(eq(orders.id, proof.orderId), eq(orders.paymentStatus, "paid"), eq(orders.paymentMethod, "bank_deposit")))
        .returning({ id: orders.id });
      if (undone) {
        await db.insert(orderStatusHistory).values({ orderId: proof.orderId, fromStatus: order?.status ?? null, toStatus: order?.status ?? "pending_confirmation", note: "Receipt no longer approved: the payment is marked as not received", actorEmail: adminEmail });
        // A refund the system opened because of this payment is no longer owed (one that was already approved or sent is left alone).
        await db.delete(refundRequests).where(and(eq(refundRequests.orderId, proof.orderId), eq(refundRequests.source, "system"), eq(refundRequests.status, "requested")));
        if (order?.booked) notice = "The order is marked as not paid again. It is already booked with TCS: check the amount the rider will collect.";
      }
    }
  }
  if (status === "rejected") {
    // The clock stood still while the receipt waited, so the shopper gets the usual time again to send the right one.
    const [settings] = await db.select({ hours: siteSettings.bankReservationHours }).from(siteSettings).where(eq(siteSettings.id, "store")).limit(1);
    const until = new Date(Date.now() + (settings?.hours ?? 6) * 60 * 60 * 1000);
    await db.update(orders).set({ reservationExpiresAt: until }).where(and(eq(orders.id, proof.orderId), eq(orders.orderStatus, "pending_confirmation"), lt(orders.reservationExpiresAt, until)));
  }

  await auditLogEntry({
    actorEmail: adminEmail,
    action: "payment-proof.review",
    entityType: "order",
    entityId: proof.orderId,
    detail: { proofId: id, status },
  });

  return { proof: row, notice };
}
