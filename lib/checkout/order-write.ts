import { eq } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { db, runAtomically } from "@/db";
import { discountRedemptions, inventoryMovements, orderIdempotencyKeys, orderItems, orderStatusHistory, orders } from "@/db/schema";

export type OrderLineWrite = { variantId: string; productId: string; productName: string; variantName: string; sku: string; unitPrice: number; quantity: number; lineTotal: number };

type NewOrder = typeof orders.$inferInsert & { id: string };

/** Every row that makes up a new website order, in the order they must be written. */
export function orderWriteStatements(input: { order: NewOrder; lines: OrderLineWrite[]; idempotencyKey: string; coupon?: { id: string; amount: number } | null }): SQL[] {
  const { order, lines, idempotencyKey, coupon } = input;
  return [
    db.insert(orders).values(order).getSQL(),
    db.insert(orderStatusHistory).values({ orderId: order.id, fromStatus: null, toStatus: "pending_confirmation", note: "Order placed", actorEmail: "customer" }).getSQL(),
    ...lines.flatMap((line) => [
      db.insert(orderItems).values({ orderId: order.id, ...line }).getSQL(),
      db.insert(inventoryMovements).values({ variantId: line.variantId, type: "reservation", quantity: line.quantity, reason: "Checkout reservation", referenceType: "order", referenceId: order.id, actorEmail: "customer" }).getSQL(),
    ]),
    ...(coupon ? [db.insert(discountRedemptions).values({ discountCodeId: coupon.id, orderId: order.id, amountDiscounted: coupon.amount }).getSQL()] : []),
    // The key is tied to the order in the same step, so a retry after a lost answer always finds this order instead of making a second one.
    db.update(orderIdempotencyKeys).set({ orderId: order.id }).where(eq(orderIdempotencyKeys.key, idempotencyKey)).getSQL(),
  ];
}

/**
 * Saves the whole order or nothing of it. When the database reports a failure the order is looked up once more: a connection that broke
 * after the save had gone through must count as a success, otherwise the shopper would be told to try again for an order that exists.
 */
export async function writeOrder(input: Parameters<typeof orderWriteStatements>[0]): Promise<void> {
  try {
    await runAtomically(orderWriteStatements(input));
  } catch (error) {
    const [saved] = await db.select({ id: orders.id }).from(orders).where(eq(orders.id, input.order.id)).limit(1).catch(() => []);
    if (!saved) throw error;
  }
}
