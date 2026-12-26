/** How long a product stays in New arrivals after the owner ticks it. */
export const NEW_ARRIVAL_DAYS = 30;

/** The moment a product that is ticked now should leave New arrivals. */
export const newArrivalExpiry = (now = Date.now()): Date => new Date(now + NEW_ARRIVAL_DAYS * 86_400_000);

/** Still a new arrival right now (ticked, and the 30 days are not over). */
export const isNewArrivalNow = (until: Date | null | undefined, now = Date.now()): boolean => !!until && until.getTime() > now;

/**
 * The small label on a product photo. "New" is never a word somebody has to remember to take off again: it shows exactly while the piece is a
 * new arrival (the same 30 days as the New arrivals page), and an old "New" typed as the label is ignored. Any other label wins over it.
 */
export function photoLabel(label: string | null | undefined, newArrivalUntil: Date | null | undefined, now = Date.now()): string {
  const own = (label ?? "").trim();
  if (own && !/^new$/i.test(own)) return own;
  return isNewArrivalNow(newArrivalUntil, now) ? "New" : "";
}
