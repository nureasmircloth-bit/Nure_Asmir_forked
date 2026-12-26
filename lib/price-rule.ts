import { eq } from "drizzle-orm";
import { db } from "@/db";
import { products } from "@/db/schema";

export const NO_PRICE_MESSAGE = "The price cannot be Rs 0. Type the price, or tick “Price on request” (or “Coming soon”) on the product.";

/** A size may only be saved without a price when its product does not show one (price on request, coming soon). Returns the message to show, or null. */
export async function zeroPriceProblem(productId: string, price: number | undefined): Promise<string | null> {
  if (price === undefined || price >= 1) return null;
  const [product] = await db.select({ onRequest: products.priceOnRequest, comingSoon: products.comingSoon }).from(products).where(eq(products.id, productId)).limit(1);
  return product?.onRequest || product?.comingSoon ? null : NO_PRICE_MESSAGE;
}
