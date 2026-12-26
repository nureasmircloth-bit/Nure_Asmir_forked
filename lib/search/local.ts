// The free, built-in search engine used only when Algolia's free allowance runs out or Algolia is
// unreachable. It is a dynamic import everywhere (see client.ts / server.ts), so shoppers never download it
// – or the product list it searches – while Algolia is working.

import MiniSearch from "minisearch";
import { foldSpelling, looksLikeCode, normaliseCode, OCCASIONS } from "./terms";
import type { SearchDoc, SearchHit } from "./types";

export function buildLocalIndex(docs: SearchDoc[]): MiniSearch<SearchDoc> {
  const index = new MiniSearch<SearchDoc>({
    idField: "objectID",
    fields: ["name", "type", "category", "color", "description", "sizesText", "skus"],
    storeFields: ["name", "slug", "price", "priceOnRequest", "comingSoon", "imageUrl", "category"],
    extractField: (doc, field) => (field === "sizesText" ? doc.sizes.join(" ") : String((doc as unknown as Record<string, unknown>)[field] ?? "")),
    processTerm: (term) => foldSpelling(term.toLowerCase()), // (kameez / waistcoat / tee are spelled many ways: see terms.ts)
    searchOptions: { boost: { name: 3, type: 2, category: 1.5 }, prefix: true, fuzzy: 0.2, combineWith: "AND" },
  });
  index.addAll(docs);
  return index;
}

/** The name with <mark> around the matched words, as plain text like Algolia sends it: safeHighlight() (terms.ts) makes it safe where it is shown. */
function highlight(name: string, queryTerms: string[]): string {
  const words = queryTerms.map((term) => term.replace(/[^\p{L}\p{N}]/gu, "")).filter((term) => term.length > 1);
  if (!words.length) return name;
  const pattern = words.map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  return name.replace(new RegExp(`(${pattern})`, "gi"), "<mark>$1</mark>");
}

export function searchLocal(index: MiniSearch<SearchDoc>, query: string, limit: number): { hits: SearchHit[]; total: number } {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  // An article number is matched as a whole (or its start), never as a near miss: SUT0204 must not show SUT0205.
  let results = looksLikeCode(query) ? index.search(normaliseCode(query), { fields: ["skus"], fuzzy: false }) : [];
  if (!results.length) {
    results = index.search(query);
    // "shadi" also shows sherwanis (after anything that really has the word)
    if (terms.some((term) => OCCASIONS[term])) {
      const seen = new Set(results.map((result) => result.id));
      results = [...results, ...index.search(terms.map((term) => OCCASIONS[term] ?? term).join(" ")).filter((result) => !seen.has(result.id))];
    }
  }
  // "AND" is precise; if it finds nothing, relax to any word so a typo in one word still shows something.
  if (!results.length && terms.length > 1) results = index.search(query, { combineWith: "OR" });
  const hits = results.slice(0, limit).map((result) => ({
    objectID: String(result.id),
    name: String(result.name),
    slug: String(result.slug),
    price: Number(result.price),
    // (the index's extractField turns every stored value into text, so false arrives as "false")
    priceOnRequest: result.priceOnRequest === true || result.priceOnRequest === "true",
    comingSoon: result.comingSoon === true || result.comingSoon === "true",
    imageUrl: (result.imageUrl as string | null) ?? null,
    category: String(result.category),
    highlight: highlight(String(result.name), terms),
  }));
  return { hits, total: results.length };
}
