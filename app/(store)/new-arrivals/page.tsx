import type { Metadata } from "next";
import { topLevel } from "@/lib/category-tree";
import { StoreFooter } from "../_components/store-footer";
import { Breadcrumbs } from "../_components/breadcrumbs";
import { ProductListJsonLd } from "../_components/product-list-jsonld";
import { ShopGrid } from "../shop/shop-grid";
import { CATALOG_PAGE_SIZE, getActiveCategories, getCatalogProducts, getPriceBands, toCard } from "@/lib/commerce";

// Same cache life as the shop: pages are refreshed at once when the owner changes anything; a product whose 30 days end drops out within 10 minutes.
export const revalidate = 600;

export const metadata: Metadata = {
  title: "New arrivals",
  description: "The newest pieces from Nure Asmir: shalwar kameez, shirts, waistcoats and more, delivered all over Pakistan with cash on delivery.",
  alternates: { canonical: "/new-arrivals" },
};

export default async function NewArrivalsPage() {
  const scope = { newArrivalsOnly: true };
  const [everyNewArrival, allCategories, bands] = await Promise.all([getCatalogProducts(scope), getActiveCategories(), getPriceBands(scope)]);
  const products = everyNewArrival.slice(0, CATALOG_PAGE_SIZE);
  const total = everyNewArrival.length;
  // Only the category tabs that really hold a new arrival: a tab with nothing in it would just show an empty page.
  const byId = new Map(allCategories.map((entry) => [entry.id, entry]));
  const topOf = (id: string) => { let entry = byId.get(id); for (let depth = 0; entry?.parentId && depth < 10; depth += 1) entry = byId.get(entry.parentId); return entry?.id; };
  const used = new Set(everyNewArrival.map((product) => topOf(product.categoryId)));
  const categories = topLevel(allCategories).filter((entry) => used.has(entry.id));
  return (
    <main className="page-fade-in">
      <header className="listing-head">
        <Breadcrumbs trail={[{ name: "New arrivals" }]} path="/new-arrivals" />
        <ProductListJsonLd name="New arrivals" path="/new-arrivals" products={products} />
        <h1 className="page-title">New arrivals</h1>
      </header>
      <ShopGrid newOnly products={products.map(toCard)} total={total} bands={bands} categories={categories.map((category) => ({ slug: category.slug, name: category.name }))} />
      <StoreFooter />
    </main>
  );
}
