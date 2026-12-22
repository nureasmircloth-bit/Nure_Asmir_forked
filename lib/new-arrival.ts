/** How long a product stays in New arrivals after the owner ticks it. */
export const NEW_ARRIVAL_DAYS = 30;

/** The moment a product that is ticked now should leave New arrivals. */
export const newArrivalExpiry = (now = Date.now()): Date => new Date(now + NEW_ARRIVAL_DAYS * 86_400_000);

/** Still a new arrival right now (ticked, and the 30 days are not over). */
export const isNewArrivalNow = (until: Date | null | undefined, now = Date.now()): boolean => !!until && until.getTime() > now;
