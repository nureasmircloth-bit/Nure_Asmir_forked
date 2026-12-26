import { parseFilters, type CatalogFilters } from "@/lib/catalog-filters";
import type { CardProduct } from "@/lib/commerce";
import type { PriceBands } from "@/lib/price-bands";

/**
 * Remembers what a shopper was looking at in a product list (how many products were loaded and which one was tapped), so Back from a product
 * returns to the same place instead of the first 24 products. Kept in this browser tab only, for half an hour.
 */
export type GridMemory = {
  at: number;
  items: CardProduct[];
  count: number;
  page: number;
  category: string;
  sort: "newest" | "low" | "high";
  filters: CatalogFilters;
  query: string;
  bands?: PriceBands;
  /** The tapped product, and how far from the top of the screen it was. */
  slug: string;
  top: number;
};

const KEEP_MS = 30 * 60 * 1000;
const PREFIX = "na-grid:";
export const gridKey = (pathname: string, search: string) => `${PREFIX}${pathname}${search}`;

/** Reads a stored entry; null when there is none, it is too old or it is not what we wrote. */
export function parseGridMemory(raw: string | null, now: number): GridMemory | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as GridMemory;
    if (!Array.isArray(value.items) || !value.items.length || typeof value.slug !== "string" || !(now - value.at < KEEP_MS)) return null;
    // (what was picked is rebuilt through the normal parser, so a damaged entry can never put the filters in a bad state)
    const { min, max, sizes, colors, inStock } = value.filters;
    const params = new URLSearchParams({ min: min == null ? "" : String(min), max: max == null ? "" : String(max), sizes: sizes.join(","), colors: colors.join(","), stock: inStock ? "1" : "" });
    return { ...value, filters: parseFilters(params) };
  } catch {
    return null;
  }
}

// Only a real "Back" (or "Forward") may restore: a shopper who opens the same list from the menu wants to start at the top.
let wentBackAt = 0;
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  window.addEventListener("popstate", () => {
    wentBackAt = Date.now();
  });
  try {
    const [entry] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
    if (entry?.type === "back_forward") wentBackAt = Date.now();
  } catch {
    // an old browser: Back inside the shop still works through popstate
  }
}

/** What to restore if this list was just reached with Back. The answer is given once. */
export function takeGridMemory(): GridMemory | null {
  const recent = Date.now() - wentBackAt < 10_000;
  wentBackAt = 0;
  if (!recent) return null;
  try {
    return parseGridMemory(window.sessionStorage.getItem(gridKey(window.location.pathname, window.location.search)), Date.now());
  } catch {
    return null;
  }
}

export function saveGridMemory(memory: Omit<GridMemory, "at">): void {
  try {
    window.sessionStorage.setItem(gridKey(window.location.pathname, window.location.search), JSON.stringify({ ...memory, at: Date.now() }));
  } catch {
    // storage full or switched off: Back then starts at the top of the list, as before
  }
}

/** Puts the tapped product back where it was on the screen, and holds it there while pictures above it load (until the shopper scrolls). */
export function scrollBackTo(slug: string, top: number): () => void {
  let live = true;
  const stop = () => {
    live = false;
    window.removeEventListener("wheel", stop);
    window.removeEventListener("touchstart", stop);
    window.removeEventListener("keydown", stop);
  };
  const place = () => {
    if (!live) return;
    const card = document.querySelector(`.shop-grid a[href="/products/${CSS.escape(slug)}"]`);
    if (card) window.scrollBy({ top: card.getBoundingClientRect().top - top, behavior: "instant" });
  };
  window.addEventListener("wheel", stop, { passive: true });
  window.addEventListener("touchstart", stop, { passive: true });
  window.addEventListener("keydown", stop);
  place();
  const timers = [50, 200, 500, 900].map((ms) => window.setTimeout(place, ms));
  const end = window.setTimeout(stop, 1000);
  return () => {
    timers.forEach((timer) => window.clearTimeout(timer));
    window.clearTimeout(end);
    stop();
  };
}
