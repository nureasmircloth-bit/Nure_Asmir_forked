import Image from "next/image";
import { topLevel } from "@/lib/category-tree";
import Link from "next/link";
import { ProductCard, ProductRail } from "./_components/store-components";
import { StoreFooter } from "./_components/store-footer";
import { CampaignCarousel } from "./_components/campaign-carousel";
import { getActiveCategories, getPublicSettings, getCampaignSlides, getCatalogProducts, getCategoryDiscounts, toCard } from "@/lib/commerce";
import { StoreJsonLd } from "./_components/store-jsonld";
import { bannerTitle } from "@/lib/banner-title";
import { BRAND } from "@/lib/brand";
import { BespokeButton } from "./_components/bespoke-button";
import { whatsappMessageLink } from "@/lib/wa-link";
import { getSiteImages } from "@/lib/site-images";
import { contrastRatio, isHexColor, luminance } from "@/lib/theme-chrome";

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
  const [products, featuredProducts, campaignSlides, allCategories, discounts, settings, blazers, suits, siteImages] = await Promise.all([
    getCatalogProducts({ newArrivalsOnly: true, limit: 12 }),
    getCatalogProducts({ featuredOnly: true, limit: 8 }),
    getCampaignSlides(),
    getActiveCategories(),
    getCategoryDiscounts().catch(() => new Map<string, number>()),
    getPublicSettings(),
    getCatalogProducts({ categorySlug: "blazers", limit: 12 }).catch(() => []),
    getCatalogProducts({ categorySlug: "western-suits", limit: 24 }).catch(() => []),
    getSiteImages(),
  ]);
  const mainCategories = topLevel(allCategories);
  const categories = mainCategories.filter((entry) => entry.showOnHome); // the cards are the top-level categories; the ones inside are reached from their page
  const otherCategories = mainCategories.filter((entry) => !entry.showOnHome);
  // the client picked the blue studio photograph (the green double-breasted suit) for laptop and phone; if that suit is ever removed, a dark blazer stands in
  const greenSuit = suits.map(toCard).find((card) => card.imageUrl && /green.*peak.*double/i.test(card.name));
  const atelierPiece = greenSuit ?? (() => { const list = blazers.map(toCard).filter((card) => card.imageUrl); return list.find((card) => /black.*textured.*notch/i.test(card.name)) ?? list.find((card) => /black|charcoal|navy|grey|dark/i.test(card.name)) ?? list[0]; })();
  // the owner can upload their own photo and pick the colours (Admin → Website pictures); words that cannot be read on the chosen background are replaced
  const atelierPhoto = siteImages.atelier_photo;
  const atelierBg = isHexColor(settings.atelierBgColor) ? settings.atelierBgColor : "";
  const atelierBase = atelierBg || "#0a0806";
  const readable = (colour: string, need: number, fallback: string) => (isHexColor(colour) && contrastRatio(colour, atelierBase) >= need ? colour : fallback);
  const atelierInk = readable(settings.atelierTextColor, 4.5, luminance(atelierBase) < 0.4 ? "#f6efe4" : "#1a1a1a");
  const atelierGold = readable(settings.atelierAccentColor, 3, atelierBg ? atelierInk : "#b08d57");
  const atelierStyle = { "--at-bg": atelierBase, "--at-text": atelierInk, "--at-accent": atelierGold, ...(atelierBg ? { background: atelierBg } : {}) } as React.CSSProperties;
  const bespokeLink = whatsappMessageLink(settings.whatsappNumber, settings.whatsappChatUrl, "Assalam o Alaikum. I would like to book a private fitting for a bespoke piece from Nure Asmir.");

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
      <CampaignCarousel slides={campaignSlides.map((slide) => ({ ...slide, title: bannerTitle(slide, allCategories) }))} />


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
          {otherCategories.length > 0 && (
            <details className="cat-more">
              <summary>View all categories</summary>
              <nav className="sub-chips" aria-label="More categories">
                {otherCategories.map((category) => (
                  <Link key={category.id} href={`/collections/${category.slug}`}>{category.name}</Link>
                ))}
                <Link href="/shop">Shop all</Link>
              </nav>
            </details>
          )}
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

      <section className="atelier" aria-labelledby="atelier-title" style={atelierStyle}>
        {(atelierPhoto?.url || atelierPiece?.imageUrl) && (
          <div className="atelier-media">
            <Image src={atelierPhoto?.url ?? atelierPiece!.imageUrl!} alt={atelierPhoto ? atelierPhoto.alt : atelierPiece!.name} fill sizes="(max-width: 800px) 100vw, 62vw" style={!atelierPhoto && greenSuit ? { objectPosition: "50% 30%" } : undefined} {...((atelierPhoto ? atelierPhoto.blurDataUrl : atelierPiece?.blurDataUrl) ? { placeholder: "blur" as const, blurDataURL: (atelierPhoto ? atelierPhoto.blurDataUrl : atelierPiece?.blurDataUrl) as string } : {})} />
          </div>
        )}
        <div className="atelier-text">
          <p className="atelier-eyebrow">By appointment</p>
          <h2 id="atelier-title">Tailoring<br />for the few.</h2>
          <p className="atelier-lead">Tell us the occasion. We will take care of the rest.</p>
          <BespokeButton href={bespokeLink} title="Book a private fitting" />
        </div>
      </section>

      <StoreFooter />
    </main>
  );
}
