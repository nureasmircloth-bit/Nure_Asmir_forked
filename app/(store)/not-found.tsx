import Link from "next/link";
import { getActiveCategories } from "@/lib/commerce";
import { topLevel } from "@/lib/category-tree";
import { StoreFooter } from "./_components/store-footer";

export const metadata = { title: "Page not found", robots: { index: false } };

/** An address of the shop that does not exist: the normal header and footer stay, with a search box and the categories to go on from. */
export default async function StoreNotFound() {
  const categories = topLevel(await getActiveCategories().catch(() => []));
  return (
    <main className="page-fade-in">
      <section className="missing">
        <h1 className="page-title">Page not found</h1>
        <p>This page has moved or no longer exists. Search for a piece, or choose a category.</p>
        <form action="/search" role="search" className="missing-search">
          <label>
            <span className="sr-only">Search the shop</span>
            <input type="search" name="q" required maxLength={100} placeholder="Search the shop" />
          </label>
          <button type="submit">Search</button>
        </form>
        <nav className="sub-chips" aria-label="Categories">
          {categories.map((category) => (
            <Link key={category.id} href={`/collections/${category.slug}`}>
              {category.name}
            </Link>
          ))}
          <Link href="/shop">Shop all</Link>
        </nav>
      </section>
      <StoreFooter />
    </main>
  );
}
