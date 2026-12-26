/** How many pieces "You may also like" shows at least, when the shop has that many. */
export const RELATED_MIN = 4;

/** The pieces of the same category come first (up to `max`). When there are fewer than four, wider lists (the category around it, then the whole shop) fill the row up to four. */
export function relatedPieces<T extends { slug: string }>(lists: T[][], slug: string, max = 10): T[] {
  const [same = [], ...wider] = lists;
  const picked = same.filter((piece) => piece.slug !== slug).slice(0, max);
  for (const piece of wider.flat()) {
    if (picked.length >= RELATED_MIN) break;
    if (piece.slug !== slug && !picked.some((other) => other.slug === piece.slug)) picked.push(piece);
  }
  return picked;
}
