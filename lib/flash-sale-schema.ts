import { z } from "zod";
import { fixedDiscountTooLarge, MAX_FIXED_DISCOUNT_PERCENT } from "@/lib/sale-price";

/**
 * What to tell the owner when a fixed amount is too much for some of the products it covers (lib/sales.ts never takes more than 80% off),
 * or null. `prices` are the prices of the sizes in the sale.
 */
export function fixedSaleWarning(discountType: "percent" | "fixed", amount: number, prices: Array<{ name: string; price: number }>): string | null {
  if (discountType !== "fixed") return null;
  const names = [...new Set(prices.filter((entry) => fixedDiscountTooLarge(entry.price, amount)).map((entry) => entry.name))];
  if (!names.length) return null;
  const listed = names.slice(0, 3).map((name) => `“${name}”`).join(", ") + (names.length > 3 ? ` and ${names.length - 3} more` : "");
  return `Rs. ${amount.toLocaleString("en-PK")} is more than ${MAX_FIXED_DISCOUNT_PERCENT}% of the price of ${listed}. There the sale stops at ${MAX_FIXED_DISCOUNT_PERCENT}% off.`;
}

/** Validation for creating / editing a flash sale (admin API). */
export const saleSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    discountType: z.enum(["percent", "fixed"]),
    discountValue: z.number().int().min(1).max(1_000_000),
    startsAt: z.string().datetime({ offset: true }),
    endsAt: z.string().datetime({ offset: true }),
    active: z.boolean().default(true),
    appliesToAll: z.boolean().default(false),
    productIds: z.array(z.string().uuid()).max(500).default([]),
  })
  .superRefine((value, ctx) => {
    if (value.discountType === "percent" && value.discountValue > 90) {
      ctx.addIssue({ code: "custom", path: ["discountValue"], message: "A percentage discount can be at most 90%." });
    }
    if (new Date(value.endsAt) <= new Date(value.startsAt)) {
      ctx.addIssue({ code: "custom", path: ["endsAt"], message: "The sale must end after it starts." });
    }
    if (!value.appliesToAll && value.productIds.length === 0) {
      ctx.addIssue({ code: "custom", path: ["productIds"], message: "Pick at least one product, or apply the sale to everything." });
    }
  });
