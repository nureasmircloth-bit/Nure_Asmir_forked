import type { Metadata } from "next";
import { Fragment } from "react";
import Image from "next/image";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { StoreFooter } from "../../_components/store-footer";
import { ProductListJsonLd } from "../../_components/product-list-jsonld";
import { ShopGrid } from "../../shop/shop-grid";
import { UnavailableNotice } from "../../_components/unavailable-notice";
import { CollectionSectionHead } from "../../_components/collection-section";
import { ProductRail } from "../../_components/store-components";
import { CATALOG_PAGE_SIZE, countCatalogProducts, getActiveCategories, getCatalogProducts, getCategoryDiscounts, getCollectionBySlug, getPriceBands, toCard } from "@/lib/commerce";
import { BRAND, siteOrigin } from "@/lib/brand";
import { switchedOffCategoryDestination } from "@/lib/unavailable-product";
import { jsonLdHtml } from "@/lib/json-ld";
import { getNonce } from "@/lib/nonce";
import { ancestry, type TreeNode } from "@/lib/category-tree";

// Short ISR window: a flash sale that goes live (or ends) shows up within about a minute. Orders are
// always priced on the server regardless of what a cached page displays.
// Pages are kept for 10 minutes. Anything the owner changes in the admin refreshes them at once (lib/storefront-cache.ts →
// /api/revalidate); only a flash sale that starts or ends on its own schedule can take up to 10 minutes to show. Orders are always priced
// on the server. A longer life also means far fewer database wake-ups from visitors and search-engine crawlers.
export const revalidate = 600;

const treeNode = (entry: { id: string; name: string; slug: string; parentId?: string; sortOrder: number }): TreeNode => ({ id: entry.id, name: entry.name, slug: entry.slug, parentId: entry.parentId ?? null, sortOrder: entry.sortOrder });

/** A slug resolves to a category first (the main storefront navigation) and otherwise to a custom,
 * admin-curated collection. */
async function resolve(slug: string) {
  const categories = await getActiveCategories();
  const category = categories.find((entry) => entry.slug === slug);
  if (category) {
    const trail = ancestry(categories.map(treeNode), category.id);
    const children = categories.filter((entry) => entry.parentId === category.id);
    return { kind: "category" as const, title: category.name, description: category.description ?? "", category, trail, children, all: categories };
  }
  const collection = await getCollectionBySlug(slug);
  if (collection) return { kind: "collection" as const, title: collection.name, description: collection.description, collection };
  return null;
}

type Section = { node: Awaited<ReturnType<typeof getActiveCategories>>[number]; items: Awaited<ReturnType<typeof getCatalogProducts>>; depth: number; headOnly: boolean; /** the row of products belongs to the block above it, which has the same name */ railOnly?: boolean };

/** The sections of a category page, one by one in the owner's order. A category that has categories inside it (Shirts -> Formal -> Business) shows its own picture and words, then the sections of the categories inside it
 * (down to three levels); a category with nothing inside shows a row of its products. One with no products at all is left out. */
async function buildSections(all: Awaited<ReturnType<typeof getActiveCategories>>, parentId: string, depth: number): Promise<Section[]> {
  const parts = await Promise.all(
    all
      .filter((entry) => entry.parentId === parentId)
      .map(async (node): Promise<Section[]> => {
        const hasInner = depth < 2 && all.some((entry) => entry.parentId === node.id);
        const inner = hasInner ? await buildSections(all, node.id, depth + 1) : [];
        if (inner.length > 0) {
          // "Formal Shirts" inside "Formal Shirts": the name and picture are shown once, with that inner category's products straight under them.
          const twin = inner.find((part) => part.depth === depth + 1 && !part.headOnly && part.node.name.trim().toLowerCase() === node.name.trim().toLowerCase());
          return [{ node, items: [], depth, headOnly: true }, ...(twin ? [{ ...twin, railOnly: true }] : []), ...inner.filter((part) => part !== twin)];
        }
        const items = await getCatalogProducts({ categorySlug: node.slug, limit: 8 }).catch(() => []);
        return items.length > 0 ? [{ node, items, depth, headOnly: false }] : [];
      }),
  );
  return parts.flat();
}

/** The owner's own words when they are a full sentence; otherwise they are completed with what the shopper gets (Google cuts descriptions at about 155 characters). */
function collectionDescription(title: string, own: string): string {
  const text = own.trim();
  if (text.length >= 70) return text.slice(0, 160);
  return `${text ? `${text.replace(/\.$/, "")}. ` : ""}Shop ${title} for men at ${BRAND.name}, delivered all over Pakistan with cash on delivery.`.slice(0, 160);
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const found = await resolve(slug);
  if (!found) return {};
  return {
    title: found.title,
    // never a bare name: say what is here and what the shopper gets (stays under about 155 characters, where Google cuts it)
    description: collectionDescription(found.title, found.description),
    alternates: { canonical: `/collections/${slug}` },
  };
}

export default async function CollectionPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const found = await resolve(slug);
  if (!found) {
    // An old category address (Pants, Accessories) goes to the nearest live page, but only while the owner has that category switched off, and never as a permanent move.
    const elsewhere = switchedOffCategoryDestination(slug, (await getActiveCategories()).map((category) => category.slug));
    if (elsewhere) redirect(elsewhere);
    notFound();
  }
  const nonce = getNonce();
  const trail: TreeNode[] = found.kind === "category" ? found.trail : [{ id: slug, name: found.title, slug, parentId: null, sortOrder: 0 }];

  // A category is read one page at a time (the rest comes from the cached /api/catalog/page); a hand-made collection is small and shown whole.
  const [products, total, bands] =
    found.kind === "collection"
      ? [found.collection.products, found.collection.products.length, undefined]
      : await Promise.all([getCatalogProducts({ categorySlug: slug, limit: CATALOG_PAGE_SIZE }), countCatalogProducts({ categorySlug: slug }), getPriceBands({ categorySlug: slug })]);
  // A category that has categories inside it (Shirts -> Linen, Casual, Formal) opens as a run of sections, one per inner category in the owner's order:
  // its picture and words, then a row of its products. An inner category with no products yet is left out.
  const sections: Section[] = found.kind === "category" && found.children.length > 0 ? await buildSections(found.all, found.category.id, 0) : [];
  // The same categories as small pictures for phones; one without its own picture shows its first product.
  const tiles = sections.flatMap((section, index) => {
    if (section.depth > 0) return [];
    const picture = section.node.imageUrl ?? section.node.heroImageUrl ?? sections.slice(index).find((later) => later.items.length > 0)?.items[0].imageUrl;
    return [{ slug: section.node.slug, name: section.node.name, picture }];
  });
  const origin = siteOrigin();
  const categoryDiscount = found.kind === "category" ? ((await getCategoryDiscounts().catch(() => new Map<string, number>())).get(found.category.id) ?? 0) : 0;
  const breadcrumbJsonLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: origin },
      ...trail.map((node, index) => ({ "@type": "ListItem", position: index + 2, name: node.name, item: `${origin}/collections/${node.slug}` })),
    ],
  };

  return (
    <main className="page-fade-in">
      <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={jsonLdHtml(breadcrumbJsonLd)} />
      <ProductListJsonLd name={found.title} path={`/collections/${slug}`} products={products} />
      <header className="listing-head">
        <nav className="breadcrumb" aria-label="Breadcrumb">
          <Link href="/">Home</Link>
          {trail.map((node, index) => (
            <Fragment key={node.id}>
              <span aria-hidden="true">/</span>
              {index === trail.length - 1 ? <span>{node.name}</span> : <Link href={`/collections/${node.slug}`}>{node.name}</Link>}
            </Fragment>
          ))}
        </nav>
        <h1 className="page-title">{found.title}</h1>
        <UnavailableNotice />
        {categoryDiscount > 0 && <p className="listing-sale">Sale on now — up to −{categoryDiscount}% off</p>}
        {found.description && <p>{found.description}</p>}
        {found.kind === "category" && found.children.length > 0 && sections.length === 0 && (
          // Categories inside this one (Shirts -> Formal Shirts): each is its own page, and this page already lists all of their products.
          <nav className="sub-chips" aria-label={`${found.title} categories`}>
            {found.children.map((child) => (<Link key={child.id} href={`/collections/${child.slug}`}>{child.name}</Link>))}
          </nav>
        )}
        {found.kind === "category" && found.children.length === 0 && found.category.subcategories && found.category.subcategories.length > 0 && (
          // The owner writes these in Admin -> Collections -> Categories (comma separated). Each one narrows this page to matching pieces (a full page load, so the grid starts with that filter).
          <nav className="sub-chips" aria-label={`${found.title} types`}>
            <a href={`/collections/${slug}`}>All</a>
            {found.category.subcategories.map((sub) => (<a key={sub} href={`/collections/${slug}?q=${encodeURIComponent(sub)}`}>{sub}</a>))}
          </nav>
        )}
      </header>
      {sections.length > 0 && (
        // Phones (storefront-ux.css hides the tall sections there): one row of small pictures, then the products.
        <nav className="sub-tiles" aria-label={`${found.title} categories`}>
          {tiles.map((tile) => (
            <Link key={tile.slug} href={`/collections/${tile.slug}`}>
              <i>{tile.picture && <Image src={tile.picture} alt="" fill sizes="92px" />}</i>
              {tile.name}
            </Link>
          ))}
        </nav>
      )}
      {sections.map(({ node, items, depth, headOnly, railOnly }) => (
        <section key={node.id} className={`csec${depth > 0 ? " csec-sub" : ""}`} aria-label={node.name}>
          {!railOnly && <CollectionSectionHead
            name={node.name}
            description={node.description}
            imageUrl={node.heroImageUrl ?? node.imageUrl}
            blurDataUrl={node.heroImageUrl ? node.heroBlurDataUrl : node.blurDataUrl}
            href={`/collections/${node.slug}`}
          />}
          {!headOnly && <ProductRail lazy products={items.map(toCard)} />}
        </section>
      ))}
      {sections.length > 0 && <h2 className="csec-all-title">All {found.title}</h2>}
      <ShopGrid products={products.map(toCard)} total={total} bands={bands} scopeCategory={found.kind === "category" ? slug : undefined} />
      <StoreFooter />
    </main>
  );
}
