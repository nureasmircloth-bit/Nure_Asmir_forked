import type { Metadata } from "next";
import { topLevel } from "@/lib/category-tree";
import { StoreFooter } from "../_components/store-footer";
import { Breadcrumbs } from "../_components/breadcrumbs";
import { ProductListJsonLd } from "../_components/product-list-jsonld";
import { UnavailableNotice } from "../_components/unavailable-notice";
import { ShopGrid } from "./shop-grid";
import { CATALOG_PAGE_SIZE, countCatalogProducts, getActiveCategories, getCatalogProducts, getPriceBands, toCard } from "@/lib/commerce";

// Short ISR window: a flash sale that goes live (or ends) shows up within about a minute. Orders are
// always priced on the server regardless of what a cached page displays.
// Pages are kept for 10 minutes. Anything the owner changes in the admin refreshes them at once (lib/storefront-cache.ts →
// /api/revalidate); only a flash sale that starts or ends on its own schedule can take up to 10 minutes to show. Orders are always priced
// on the server. A longer life also means far fewer database wake-ups from visitors and search-engine crawlers.
export const revalidate = 600;

export const metadata: Metadata = {
  title: "Shop all",
  description: "Shop the full Nure Asmir range: shalwar kameez, shirts, waistcoats, suits, blazers and accessories.",
  alternates: { canonical: "/shop" },
};

export default async function ShopPage() {
  // Only the first page is read here; tabs, sorting and Show more come from the cached /api/catalog/page.
  const [products, total, categories, bands] = await Promise.all([getCatalogProducts({ limit: CATALOG_PAGE_SIZE }), countCatalogProducts(), getActiveCategories().then(topLevel), getPriceBands()]);
  return (
    <main className="page-fade-in">
      <header className="listing-head">
        <Breadcrumbs trail={[{ name: "Shop" }]} path="/shop" />
        <ProductListJsonLd name="Shop all" path="/shop" products={products} />
        <h1 className="page-title">Shop all</h1>
        <UnavailableNotice />
      </header>
      <ShopGrid products={products.map(toCard)} total={total} bands={bands} categories={categories.map((category) => ({ slug: category.slug, name: category.name }))} />
      <StoreFooter />
    </main>
  );
}
