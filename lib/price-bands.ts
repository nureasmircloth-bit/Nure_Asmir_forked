/** The quick price buttons above the product grid, and which of them have something to show. Pure, so the server and the grid share it. */
export type PriceBands = { low: boolean; mid: boolean; high: boolean };

export function bandsOf(prices: number[]): PriceBands {
  return { low: prices.some((price) => price <= 5000), mid: prices.some((price) => price >= 5000 && price <= 10000), high: prices.some((price) => price >= 10000) };
}
