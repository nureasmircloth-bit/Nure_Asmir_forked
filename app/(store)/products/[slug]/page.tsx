import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getActiveCategories, getCatalogProducts, getDeliverySummary, getProductBySlug, getPublicSettings, toCard } from "@/lib/commerce";
import { RELATED_MIN, relatedPieces } from "@/lib/related";
import { unavailableProductDestination } from "@/lib/unavailable-product";
import { BRAND, siteOrigin } from "@/lib/brand";
import { jsonLdHtml } from "@/lib/json-ld";
import { getNonce } from "@/lib/nonce";
import { isDeliveryMode, purchasePromise } from "@/lib/shop-rules";
import { ProductRail } from "../../_components/store-components";
import { StoreFooter } from "../../_components/store-footer";
import { ProductView } from "./product-view";

// Pages are kept for 10 minutes. Anything the owner changes in the admin refreshes them at once (lib/storefront-cache.ts →
// /api/revalidate); only a flash sale that starts or ends on its own schedule can take up to 10 minutes to show. Orders are always priced
// on the server. A longer life also means far fewer database wake-ups from visitors and search-engine crawlers.
export const revalidate = 600;

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const product = await getProductBySlug(slug);
  if (!product) return {};
  // the page template adds the shop name, so a title that already ends with it ("... – Nure Asmir", "... by Nure Asmir") would show it twice
  const title = (product.seoTitle || product.name).replace(new RegExp(`\\s*(?:[–—|-]|by)\\s*${BRAND.name}\\s*$`, "i"), "").trim() || product.name;
  // the owner's own words first; otherwise a full sentence that says what it is and what the shopper gets (about 155 characters is where Google cuts it)
  const fallback = `${product.name}${product.color ? ` in ${product.color}` : ""} from ${BRAND.name}. Delivered all over Pakistan with cash on delivery and easy exchanges.`;
  const description = (product.seoDescription || (product.shortDescription && product.shortDescription.length >= 60 ? product.shortDescription : `${product.shortDescription ? product.shortDescription.replace(/\.$/, "") + ". " : ""}${fallback}`)).slice(0, 160);
  return {
    title,
    description,
    alternates: { canonical: `/products/${product.slug}` },
    openGraph: { title, description, type: "website", images: product.imageUrl ? [{ url: absolute(product.imageUrl) }] : undefined },
  };
}

function absolute(url: string): string {
  return url.startsWith("http") ? url : `${siteOrigin()}${url}`;
}

export default async function ProductPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [product, settings, delivery] = await Promise.all([getProductBySlug(slug), getPublicSettings(), getDeliverySummary()]);
  const nonce = getNonce();
  // A product that no longer exists sends the visitor to the nearest collection (or New arrivals) with a note that it is currently not available.
  if (!product) redirect(unavailableProductDestination(slug, (await getActiveCategories()).map((category) => category.slug)));

  const origin = siteOrigin();
  const fallbackImage = "/placeholder.webp";
  const primaryImage = absolute(product.imageUrl ?? fallbackImage);
  const canonicalUrl = `${origin}/products/${product.slug}`;
  // "You may also like" is extra: if the database hiccups while loading it, try once more and otherwise show the product without it rather than an error page.
  const loadRelated = () => getCatalogProducts({ categorySlug: product.category, limit: 11 });
  const relatedLists = [await loadRelated().catch(() => loadRelated()).catch(() => [])];
  if (relatedPieces(relatedLists, product.slug).length < RELATED_MIN) {
    // A small category: pieces from the category around it, then the newest of the whole shop, fill the row.
    const categories = await getActiveCategories().catch(() => []);
    const around = categories.find((category) => category.id === categories.find((own) => own.slug === product.category)?.parentId);
    relatedLists.push(...(await Promise.all([around ? getCatalogProducts({ categorySlug: around.slug, limit: 8 }).catch(() => []) : [], getCatalogProducts({ limit: 8 }).catch(() => [])])));
  }
  const related = relatedPieces(relatedLists, product.slug).map(toCard);

  const breadcrumbJsonLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      { "@type": "ListItem", position: 1, name: "Home", item: origin },
      { "@type": "ListItem", position: 2, name: product.type, item: `${origin}/collections/${product.category}` },
      { "@type": "ListItem", position: 3, name: product.name, item: canonicalUrl },
    ],
  };

  // What Google shows next to the product: how long the return window is and what delivery costs and takes. These come from the same Settings and delivery zones the shop itself uses.
  const range = (minValue: number, maxValue: number) => ({ "@type": "QuantitativeValue", minValue, maxValue, unitCode: "DAY" });
  const bespoke = product.fulfilment === "bespoke";
  const returnPolicy = {
    "@type": "MerchantReturnPolicy",
    applicableCountry: "PK",
    // Made-to-order pieces can only come back when they arrive defective (see the returns policy); ready-to-wear pieces have the return window from Settings.
    returnPolicyCategory: bespoke ? "https://schema.org/MerchantReturnNotPermitted" : "https://schema.org/MerchantReturnFiniteReturnWindow",
    ...(bespoke ? {} : { merchantReturnDays: settings.refundWindowDays, returnMethod: "https://schema.org/ReturnByMail" }),
    merchantReturnLink: `${origin}/policies/returns`,
  };
  const handling = (bespoke ? settings.bespokeDeliveryText : settings.readyDeliveryText).match(/\d+/g)?.map(Number) ?? [];
  const shippingDetails = delivery
    ? {
        "@type": "OfferShippingDetails",
        shippingRate: { "@type": "MonetaryAmount", value: delivery.minCharge, currency: "PKR" },
        shippingDestination: { "@type": "DefinedRegion", addressCountry: "PK" },
        deliveryTime: {
          "@type": "ShippingDeliveryTime",
          // Ready to wear leaves within a day; a made-to-order piece takes the time shown on its page to make.
          handlingTime: bespoke && handling.length ? range(Math.min(...handling), Math.max(...handling)) : range(0, 1),
          transitTime: range(delivery.minDays, delivery.maxDays),
        },
      }
    : undefined;
  const offer = (price: number, available: number) => ({
    "@type": "Offer",
    priceCurrency: "PKR",
    price,
    availability: available > 0 ? "https://schema.org/InStock" : "https://schema.org/OutOfStock",
    itemCondition: "https://schema.org/NewCondition",
    url: canonicalUrl,
    hasMerchantReturnPolicy: returnPolicy,
    ...(shippingDetails ? { shippingDetails } : {}),
  });
  const description = product.seoDescription || product.shortDescription || product.description;
  const sizeVaries = product.variants.some((variant) => variant.size);
  // Each colour is described with its own photo (photos are linked to a colour through one of its sizes).
  const photoFor = (color: string): string => {
    const sameColour = new Set(product.variants.filter((variant) => variant.color === color).map((variant) => variant.id));
    const own = product.images.find((image) => image.variantId && sameColour.has(image.variantId));
    return own ? absolute(own.url) : primaryImage;
  };
  const keywordList = product.seoKeywords?.split(",").map((word) => word.trim()).filter(Boolean).slice(0, 15).join(", ");
  // A product with no price (price on request, coming soon) has no offer, and Google needs an offer, a review or a rating to accept it: such a product gets no product data.
  const jsonLd =
    product.priceOnRequest || product.comingSoon
      ? null
      : product.variants.length >= 2
      ? {
          "@context": "https://schema.org",
          "@type": "ProductGroup",
          name: product.name,
          description,
          ...(keywordList ? { keywords: keywordList } : {}),
          brand: { "@type": "Brand", name: BRAND.name },
          productGroupID: product.id,
          variesBy: [...(sizeVaries ? ["https://schema.org/size"] : []), "https://schema.org/color"],
          hasVariant: product.variants.map((variant) => ({
            "@type": "Product",
            name: `${product.name} — ${variant.name}`,
            description,
            sku: variant.sku,
            color: variant.color,
            ...(variant.size ? { size: variant.size } : {}),
            image: [photoFor(variant.color)],
            offers: offer(variant.price, variant.available),
          })),
        }
      : {
          "@context": "https://schema.org",
          "@type": "Product",
          name: product.name,
          image: [primaryImage],
          description,
          ...(keywordList ? { keywords: keywordList } : {}),
          sku: product.sku,
          brand: { "@type": "Brand", name: BRAND.name },
          offers: offer(product.price, product.stock),
        };

  return (
    <main className="page-fade-in">
      {jsonLd && <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={jsonLdHtml(jsonLd)} />}
      <script type="application/ld+json" nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={jsonLdHtml(breadcrumbJsonLd)} />
      <section className="product-page">
        <ProductView
          product={product}
          fallback={fallbackImage}
          codReservationHours={settings.codReservationHours}
          freeDeliveryThreshold={settings.freeDeliveryThreshold}
          refundWindowDays={settings.refundWindowDays}
          whatsappNumber={settings.whatsappNumber}
          whatsappChatUrl={settings.whatsappChatUrl}
          deliveryText={product.fulfilment === "bespoke" ? settings.bespokeDeliveryText : settings.readyDeliveryText}
          productUrl={canonicalUrl}
          promise={purchasePromise({ mode: isDeliveryMode(settings.deliveryMode) ? settings.deliveryMode : "zones", flatCharge: settings.flatDeliveryCharge, lowestZoneCharge: delivery?.minCharge ?? null, freeAbove: settings.freeDeliveryThreshold, price: product.price, exchangeDays: product.fulfilment === "bespoke" ? 0 : settings.refundWindowDays })}
        />
      </section>
      {related.length > 0 && (
        <section className="rail-section" aria-labelledby="related-title">
          <h2 className="section-title" id="related-title">You may also like</h2>
          <ProductRail products={related} />
        </section>
      )}
      <div style={{ height: 64 }} />
      <StoreFooter />
    </main>
  );
}
