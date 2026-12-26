import { algoliasearch } from "algoliasearch";
import { buildSearchDocs } from "./docs";
import { OCCASIONS, SPELLINGS } from "./terms";
import type { SearchDoc } from "./types";
import { counted } from "@/lib/usage";
import { reportServerError } from "@/lib/sentry-server";

/**
 * Server-side Algolia indexing. The storefront's search box queries the index directly with a
 * search-only key (NEXT_PUBLIC_ALGOLIA_SEARCH_KEY); everything here uses the write key, which only
 * ever exists in server env (ALGOLIA_ADMIN_KEY). Indexing is best-effort: a search-index hiccup must
 * never fail a product save, so the sync helpers swallow and log errors.
 */
export type SearchRecord = SearchDoc;

export function indexName(): string {
  return process.env.ALGOLIA_INDEX_NAME || "nure_asmir_products";
}

function adminClient() {
  const appId = process.env.ALGOLIA_APP_ID || process.env.NEXT_PUBLIC_ALGOLIA_APP_ID;
  const key = process.env.ALGOLIA_ADMIN_KEY;
  if (!appId || !key) return null;
  return counted("algolia", algoliasearch(appId, key));
}

export async function configureIndex(): Promise<void> {
  const client = adminClient();
  if (!client) return;
  await client.setSettings({
    indexName: indexName(),
    indexSettings: {
      searchableAttributes: ["name", "unordered(skus)", "unordered(type)", "unordered(category)", "unordered(color)", "unordered(description)"],
      attributesForFaceting: ["searchable(category)", "filterOnly(categorySlug)", "color", "sizes", "inStock"],
      customRanking: ["desc(featured)", "desc(publishedAt)"],
      attributesToHighlight: ["name"],
      attributesToSnippet: [],
      typoTolerance: true,
      disableTypoToleranceOnAttributes: ["skus"], // an article number must match exactly (or as a start), never as a near miss
      minWordSizefor1Typo: 3,
      minWordSizefor2Typos: 6,
      removeStopWords: false,
      ignorePlurals: true,
    },
  });
  await client.saveSynonyms({
    indexName: indexName(),
    replaceExistingSynonyms: true,
    synonymHit: [
      { objectID: "kameez-shalwar", type: "synonym", synonyms: ["shalwar kameez", "shalwar qameez", "salwar kameez", "kameez shalwar"] },
      { objectID: "two-words", type: "synonym", synonyms: ["waistcoat", "waist coat"] },
      { objectID: "tee-two-words", type: "synonym", synonyms: ["tee", "t shirt"] },
      { objectID: "card-holder", type: "synonym", synonyms: ["wallet", "card holder"] },
      // Kameez / waistcoat / shalwar are spelled many ways in Pakistan: the same list the built-in search uses.
      ...SPELLINGS.map((words) => ({ objectID: `spelling-${words[0]}`, type: "synonym" as const, synonyms: words })),
      // "wedding" also shows sherwanis, but "sherwani" does not show everything that mentions a wedding.
      ...Object.entries(OCCASIONS).map(([input, product]) => ({ objectID: `occasion-${input}`, type: "oneWaySynonym" as const, input, synonyms: [product] })),
    ],
  });
}

/** Rebuilds the whole index from the database (settings + synonyms included). */
export async function reindexAll(): Promise<{ indexed: number }> {
  const client = adminClient();
  if (!client) throw new Error("ALGOLIA_APP_ID / ALGOLIA_ADMIN_KEY are not set");
  const records = await buildSearchDocs();
  await configureIndex();
  await client.replaceAllObjects({ indexName: indexName(), objects: records as unknown as Record<string, unknown>[] });
  return { indexed: records.length };
}

/**
 * Runs one search update, once more after a short pause if it fails (a passing network hiccup), and only then tells Sentry: a product the search
 * does not know about stays missing until the nightly rebuild, so the owner's team must hear about it. Never throws.
 */
async function updateSearchWithRetry(what: string, productId: string, job: () => Promise<void>): Promise<void> {
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await job();
      return;
    } catch (error) {
      console.error(`Algolia ${what} failed for product`, productId, `(attempt ${attempt})`, error);
      if (attempt === 2) reportServerError({ name: "SearchSyncError", message: `Algolia ${what} failed for product ${productId}: ${error instanceof Error ? error.message : String(error)}` }, { path: `search/${what}/${productId}` });
      else await new Promise((resolve) => setTimeout(resolve, 400));
    }
  }
}

/** Re-indexes (or removes, if no longer published) one product. Never throws. */
export async function syncProductSearch(productId: string): Promise<void> {
  await updateSearchWithRetry("sync", productId, async () => {
    const client = adminClient();
    if (!client) return;
    const [record] = await buildSearchDocs(productId);
    if (record) await client.saveObject({ indexName: indexName(), body: record as unknown as Record<string, unknown> });
    else await client.deleteObject({ indexName: indexName(), objectID: productId });
  });
}

export async function removeProductFromSearch(productId: string): Promise<void> {
  await updateSearchWithRetry("delete", productId, async () => {
    const client = adminClient();
    if (!client) return;
    await client.deleteObject({ indexName: indexName(), objectID: productId });
  });
}
