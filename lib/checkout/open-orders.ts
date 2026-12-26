import { and, eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { phoneDigits } from "@/db/sql-compat";
import { orders } from "@/db/schema";
import { toLocalMobile } from "@/lib/phone";

/** How many orders of one phone number may wait for the shop's call at the same time. (The test server raises it: its tests share one number.) */
export const OPEN_ORDERS_PER_PHONE = Number(process.env.OPEN_ORDERS_PER_PHONE) || 3;

/** Unconfirmed orders hold stock, so one number cannot keep adding them: true when this number already has as many as allowed. */
export async function hasTooManyOpenOrders(phone: string): Promise<boolean> {
  const local = toLocalMobile(phone);
  if (!local) return false;
  const [row] = await db
    .select({ count: sql<number>`count(*)` })
    .from(orders)
    .where(and(eq(orders.orderStatus, "pending_confirmation"), sql`${phoneDigits(orders.customerPhone)} like ${`%${local.slice(1)}`}`));
  return Number(row?.count ?? 0) >= OPEN_ORDERS_PER_PHONE;
}
