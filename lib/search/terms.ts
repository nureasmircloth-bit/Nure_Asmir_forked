/** Words shoppers use for our products, spelled the many ways they are spelled in Pakistan, and article numbers typed in any form.
 * One list for every search engine (Algolia, the built-in one and the plain database search), so they can never drift apart. Pure: no database, no network. */

/** Words that mean the same thing; the first one of each line is the spelling the built-in search stores. */
export const SPELLINGS: string[][] = [
  ["kameez", "qameez", "kamiz", "qamiz", "kamees", "qamees"],
  ["shalwar", "salwar", "shalvar", "shalwaar"],
  ["kurta", "kurtah", "kurtha"],
  ["waistcoat", "waskat", "wasket", "waskit", "waistcot", "vest", "gilet"],
  ["sherwani", "shairwani", "sherwaani"],
  ["tee", "tshirt", "t-shirt"],
  ["pants", "pant", "trousers", "trouser", "cargo"],
  ["wallet", "bifold", "purse", "cardholder"],
];

/** An occasion that should also show a product (searching "wedding" shows sherwanis; searching "sherwani" does not show everything that mentions a wedding). */
export const OCCASIONS: Record<string, string> = { wedding: "sherwani", shadi: "sherwani", shaadi: "sherwani", barat: "sherwani", baraat: "sherwani", groom: "sherwani", dulha: "sherwani" };

const CANONICAL = new Map(SPELLINGS.flatMap((group) => group.map((word) => [word, group[0]] as const)));

/** The one spelling a word is stored under ("qameez" -> "kameez"). */
export const foldSpelling = (word: string): string => CANONICAL.get(word) ?? word;

/** Every word worth looking for when a shopper types this one (itself first). */
export function alternatives(word: string): string[] {
  const lower = word.toLowerCase();
  const group = SPELLINGS.find((words) => words.includes(lower)) ?? [];
  const occasion = OCCASIONS[lower];
  return [...new Set([lower, ...group, ...(occasion ? [occasion] : [])])];
}

/** "SUT 0204-m" -> "sut0204m": an article number without its capitals, spaces, dashes and dots. */
export const normaliseCode = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Does this look like an article number (SUT0204, for-134, "WKT 222", NA-SX-OGF) and not like words? */
export function looksLikeCode(text: string): boolean {
  const code = normaliseCode(text);
  if (code.length > 30) return false;
  return /^[a-z]{2,3}\d{2,}[a-z0-9]*$/.test(code) || /^\s*na(-[a-z0-9]+){2,}\s*$/i.test(text);
}

/** The article number all sizes of a product share: the size at the end of one size's code is dropped (FOR-134-14.5-SLIM of size "14.5 (SLIM)" -> for134). */
export function articleBase(sku: string, size: string | null | undefined): string {
  const code = normaliseCode(sku);
  const end = normaliseCode(size ?? "");
  return end && code.length > end.length + 2 && code.endsWith(end) ? code.slice(0, -end.length) : code;
}

/** What the search index stores for a product's article numbers: as printed, and in the plain form a shopper may type. */
export function searchableCodes(variants: Array<{ sku: string; size?: string | null }>): string {
  const printed = variants.map((variant) => variant.sku.trim()).filter(Boolean);
  const plain = variants.filter((variant) => variant.sku.trim()).flatMap((variant) => [articleBase(variant.sku, variant.size), normaliseCode(variant.sku)]);
  return [...new Set([...printed, ...plain])].join(" ");
}

/** The product whose article number (or the code of one of its sizes) is exactly what was typed; null when none, or when two products share it. */
export function exactCodeMatch<T extends { slug: string; sku: string; size: string | null }>(typed: string, rows: T[]): string | null {
  const code = normaliseCode(typed);
  const slugs = new Set(rows.filter((row) => normaliseCode(row.sku) === code || articleBase(row.sku, row.size) === code).map((row) => row.slug));
  return slugs.size === 1 ? [...slugs][0] : null;
}

/** A product name with <mark> around the matched words, made safe to put on the page: everything except those marks is escaped, so a name can never inject markup.
 * The engines hand over the name as plain text (an "&" is just "&"), and it is escaped here, once. */
export function safeHighlight(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/&lt;mark&gt;/g, "<mark>")
    .replace(/&lt;\/mark&gt;/g, "</mark>");
}
