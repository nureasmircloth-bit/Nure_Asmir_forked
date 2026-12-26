import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { inChunks } from "@/db/sql-compat";
import { products, productVariants } from "@/db/schema";
import { fixedSaleWarning } from "@/lib/flash-sale-schema";

/** Looks up the products a sale covers and says which of them are too cheap for its fixed amount (see fixedSaleWarning). */
export async function saleWarning(sale: { discountType: "percent" | "fixed"; discountValue: number; appliesToAll: boolean; productIds: string[] }): Promise<string | null> {
  if (sale.discountType !== "fixed") return null;
  const load = (ids?: string[]) =>
    db
      .select({ name: products.name, price: productVariants.price })
      .from(productVariants)
      .innerJoin(products, eq(products.id, productVariants.productId))
      .where(and(eq(products.status, "published"), eq(productVariants.status, "active"), ids ? inArray(products.id, ids) : undefined));
  return fixedSaleWarning(sale.discountType, sale.discountValue, sale.appliesToAll ? await load() : await inChunks(sale.productIds, load, 90)); // (90: the two status values count towards D1's 100)
}
