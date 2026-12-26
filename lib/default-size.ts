import { eq } from "drizzle-orm";
import { db } from "@/db";
import { productVariants } from "@/db/schema";

export type SizeForDefault = { id: string; isDefault: boolean; status: string; available: number };

/**
 * Which size a product shows first (its price and picture in lists come from it): the chosen one while it is active, else the first active size,
 * one that can be bought if there is any. Null when the product has no active size. `sizes` come in the order they were added.
 */
export function pickDefaultSize(sizes: SizeForDefault[]): string | null {
  const active = sizes.filter((size) => size.status === "active");
  return (active.find((size) => size.isDefault) ?? active.find((size) => size.available > 0) ?? active[0])?.id ?? null;
}

/** Makes sure a product has exactly one default size and that it is an active one. Call after a size was added, removed, hidden or un-chosen. */
export async function ensureDefaultSize(productId: string): Promise<void> {
  const sizes = await db
    .select({ id: productVariants.id, isDefault: productVariants.isDefault, status: productVariants.status, stock: productVariants.stockQuantity, reserved: productVariants.reservedQuantity })
    .from(productVariants)
    .where(eq(productVariants.productId, productId))
    .orderBy(productVariants.createdAt);
  const chosen = pickDefaultSize(sizes.map((size) => ({ ...size, available: size.stock - size.reserved })));
  if (!chosen) return; // nothing active: the old default stays, so the product keeps a price in the admin
  // The new default first: a stop in between leaves two defaults (still shown), never none (the product would vanish from the shop).
  if (!sizes.find((size) => size.id === chosen)!.isDefault) await db.update(productVariants).set({ isDefault: true }).where(eq(productVariants.id, chosen));
  for (const size of sizes) if (size.isDefault && size.id !== chosen) await db.update(productVariants).set({ isDefault: false }).where(eq(productVariants.id, size.id));
}
