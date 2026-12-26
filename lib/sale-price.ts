/** "Rs 2,000 off" is fine on a Rs 5,000 kurta, on a Rs 2,100 one it would give it away: a fixed amount never takes more than this share of the price. */
export const MAX_FIXED_DISCOUNT_PERCENT = 80;

/** Price after one discount; never below Rs. 1 and never above the original. A fixed amount leaves at least a fifth of the price. */
export function discountedPrice(price: number, type: "percent" | "fixed", value: number): number {
  const next = type === "percent" ? Math.round((price * (100 - Math.min(100, Math.max(0, value)))) / 100) : Math.max(price - value, Math.ceil((price * (100 - MAX_FIXED_DISCOUNT_PERCENT)) / 100));
  return Math.min(price, Math.max(1, next));
}

/** True when a fixed amount is more than the share allowed above, so the full amount will not be taken off. */
export const fixedDiscountTooLarge = (price: number, value: number): boolean => price > 0 && value > (price * MAX_FIXED_DISCOUNT_PERCENT) / 100;
