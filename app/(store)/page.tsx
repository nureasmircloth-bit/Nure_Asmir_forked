import Image from "next/image";
import { topLevel } from "@/lib/category-tree";
import Link from "next/link";
import { ProductCard, ProductRail } from "./_components/store-components";
import { StoreFooter } from "./_components/store-footer";
import { CampaignCarousel } from "./_components/campaign-carousel";
import { getActiveCategories, getPublicSettings, getCampaignSlides, getCatalogProducts, getCategoryDiscounts, toCard } from "@/lib/commerce";
import { StoreJsonLd } from "./_components/store-jsonld";
import { BRAND } from "@/lib/brand";
import { BespokeButton } from "./_components/bespoke-button";
import { whatsappMessageLink } from "@/lib/wa-link";

// Short ISR window: a flash sale that goes live (or ends) shows up within about a minute. Orders are
// always priced on the server regardless of what a cached page displays.
// Pages are kept for 10 minutes. Anything the owner changes in the admin refreshes them at once (lib/storefront-cache.ts →
// /api/revalidate); only a flash sale that starts or ends on its own schedule can take up to 10 minutes to show. Orders are always priced
// on the server. A longer life also means far fewer database wake-ups from visitors and search-engine crawlers.
export const revalidate = 600;

// One address per page, so Google never treats "/?utm=…" or "/?ref=…" as separate pages.
export const metadata = { alternates: { canonical: "/" } };

export default async function Home() {
  // Only what this page shows is read: the newest dozen and the owner's featured picks, never the whole catalogue.
  const [products, featuredProducts, campaignSlides, categories, discounts, settings] = await Promise.all([
    getCatalogProducts({ newArrivalsOnly: true, limit: 12 }),
    getCatalogProducts({ featuredOnly: true, limit: 8 }),
    getCampaignSlides(),
    getActiveCategories().then((list) => topLevel(list).filter((entry) => entry.showOnHome)), // the cards are the top-level categories; the ones inside are reached from their page
    getCategoryDiscounts().catch(() => new Map<string, number>()),
    getPublicSettings(),
  ]);
  const bespokeLink = whatsappMessageLink(settings.whatsappNumber, settings.whatsappChatUrl, "Assalam o Alaikum. I would like a bespoke piece from Nure Asmir, made to my measure.");

  // `products` arrives newest-first. "New arrivals" is the newest dozen of the products the owner ticked as new arrivals (still inside their 30 days); "Featured" is whatever the
  // owner has ticked "Featured on homepage" in the admin panel (hidden if nothing is featured, so
  // the page never repeats the same products twice in a row).
  const newArrivals = products.slice(0, 12).map(toCard);
  const featured = featuredProducts.map(toCard);
  const showFeatured = featured.length >= 4 && featured.some((product) => !newArrivals.slice(0, 5).some((entry) => entry.id === product.id));

  return (
    <main className="page-fade-in">
      <h1 className="sr-only">{BRAND.name} — {BRAND.descriptor}. {BRAND.tagline}.</h1>
      <StoreJsonLd />
      <CampaignCarousel slides={campaignSlides} />


      {categories.length > 0 && (
        <section className="cat-section" aria-label="Shop by category">
          <div className="cat-grid">
            {categories.map((category, index) => (
              <Link href={`/collections/${category.slug}`} className="cat-tile" key={category.id}>
                <div className="cat-tile-media">
                  <Image
                    src={category.imageUrl ?? "/placeholder.webp"}
                    alt={category.name}
                    fill
                    sizes="(max-width: 700px) 46vw, 25vw"
                    priority={index < 4}
                    {...(category.blurDataUrl ? { placeholder: "blur" as const, blurDataURL: category.blurDataUrl } : {})}
                  />
                </div>
                {discounts.get(category.id) ? <span className="cat-tile-sale">Up to −{discounts.get(category.id)}%</span> : null}
                <h3>{category.name}</h3>
              </Link>
            ))}
          </div>
        </section>
      )}

      {newArrivals.length > 0 && (
        <section className="rail-section" aria-labelledby="new-title">
          <h2 className="section-title" id="new-title">New arrivals</h2>
          <ProductRail products={newArrivals} />
          <div className="rail-foot">
            <Link href="/new-arrivals" className="text-link">
              View all <span aria-hidden="true">→</span>
            </Link>
          </div>
        </section>
      )}

      {showFeatured && (
        <section className="section" aria-labelledby="featured-title">
          <h2 className="section-title" id="featured-title">Featured</h2>
          <div className="product-grid">
            {featured.slice(0, 4).map((product) => (
              <ProductCard key={product.slug} product={product} sizes="(max-width: 700px) 46vw, 25vw" />
            ))}
          </div>
        </section>
      )}

      <section className="bespoke-strip" aria-labelledby="bespoke-title">
        <p className="bespoke-eyebrow">Bespoke</p>
        <h2 id="bespoke-title">Your design, tailored to you</h2>
        <p className="bespoke-lead">Choose the fabric, the cut and the details. Talk to our tailor directly and we will make it to your measure.</p>
        <BespokeButton href={bespokeLink} />
      </section>

      <StoreFooter />
    </main>
  );
}
