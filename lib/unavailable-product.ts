/**
 * A product address that no longer has a product (it was removed or renamed) is not left as a dead end: the visitor is sent to the nearest
 * collection, or to New arrivals, with a note that the piece is currently not available. The collection is guessed from the words in the old address.
 */
const RULES: Array<[RegExp, string]> = [
  [/belt|wallet|leather/, "leather-accessories"],
  [/kameez|shalwar/, "shalwar-kameez"],
  [/kurta|pajama/, "kurta-pajama"],
  [/waistcoat/, "waistcoats"],
  [/sherwani/, "sherwanis"],
  [/blazer/, "blazers"],
  [/safari/, "safari-suits"],
  [/prince/, "prince-suits"],
  [/suit/, "western-suits"],
  [/shirt/, "shirts"],
];

/** The collection that fits an old product address best, or null when nothing matches. */
export function guessCollectionSlug(productSlug: string): string | null {
  const text = productSlug.toLowerCase();
  return RULES.find(([pattern]) => pattern.test(text))?.[1] ?? null;
}

/** Where to send a visitor who asked for a product that is gone. `existing` is the list of collection slugs that are live now. */
export function unavailableProductDestination(productSlug: string, existing: string[]): string {
  const guess = guessCollectionSlug(productSlug);
  const base = guess && existing.includes(guess) ? `/collections/${guess}` : "/shop";
  return `${base}?notice=unavailable`;
}
