// Creating one product (with its colours and sizes) from the importer's JSON shape. Used by the admin's bulk upload (app/api/admin/products/import) and by the AI connection (lib/import/create-from-sheet.ts).

import { db } from "@/db";
import { products, productVariants } from "@/db/schema";
import { splitCategoryPath } from "@/lib/category-tree";
import { addSubcategory, ensureCategory } from "@/lib/categories";
import { slugify } from "@/lib/slug";
import { generateSeoFields } from "@/lib/ai/seo";
import { isUniqueViolation } from "@/lib/db/errors";
import { ensureDefaultSize } from "@/lib/default-size";
import { formatDimensions, joinCareInstructions, joinListField, normalizeGender, type ProductImport } from "@/lib/import/product-import-schema";

export type ImageJob = { file: string; isPrimary: boolean; order: number; alt: string; variantId?: string };

export type ImportResult = {
  index: number;
  name: string;
  success: boolean;
  productId?: string;
  images?: ImageJob[];
  variantErrors?: string[];
  error?: string;
};

/** Saves one product and its variants. The pictures are NOT stored here: the answer lists which picture belongs where (`images`), and the caller attaches them. */
export async function importOne(item: ProductImport, index: number): Promise<ImportResult> {
  // A category name that does not exist yet is created on the spot (the owner types a new one in the sheet and it simply appears).
  const category = await ensureCategory(item.category);

  const slug = slugify(item.slug || item.name);
  const subcategory = item.subcategory?.trim().replace(/\s+/g, " ") || null;
  const dimensions = formatDimensions(item.dimensions);
  const careInstructions = joinCareInstructions(item.careInstructions);
  const pattern = item.attributes?.pattern;
  const style = joinListField(item.attributes?.style);
  const occasion = joinListField(item.attributes?.occasion);
  const gender = normalizeGender(item.attributes?.gender);
  const countryOfOrigin = item.attributes?.countryOfOrigin;
  const googleProductCategory = item.attributes?.googleProductCategory;

  // Honor explicitly-authored SEO copy when provided — the admin form never exposes these fields
  // (drafted automatically instead, see lib/ai/seo.ts), but a prepared JSON import is a deliberate
  // power-user path where hand-written SEO copy should win over an AI guess.
  const seoTitle = item.seo?.title;
  const seoDescription = item.seo?.description;
  const seo =
    seoTitle || seoDescription
      ? null
      : await generateSeoFields({
          name: item.name,
          typeLabel: item.typeLabel,
          categoryName: category.name,
          color: item.primaryColour,
          material: item.material,
          shortDescription: item.shortDescription,
          description: item.description,
        });

  let productRow;
  try {
    [productRow] = await db
      .insert(products)
      .values({
        categoryId: category.id,
        name: item.name,
        slug,
        typeLabel: item.typeLabel,
        subcategory,
        comingSoon: item.comingSoon ?? false,
        priceOnRequest: item.priceOnRequest ?? false,
        shortDescription: item.shortDescription || null,
        description: item.description || null,
        material: item.material || null,
        dimensions: dimensions || null,
        careInstructions: careInstructions || null,
        status: item.visibility ?? "draft",
        featured: item.featured ?? false,
        badge: item.badge || null,
        seoTitle: seoTitle || seo?.seoTitle || null,
        seoDescription: seoDescription || seo?.seoDescription || null,
        pattern: pattern || null,
        primaryColour: item.primaryColour || null,
        occasion: occasion || null,
        style: style || null,
        countryOfOrigin: countryOfOrigin || null,
        gender,
        googleProductCategory: googleProductCategory || null,
        publishedAt: item.visibility === "published" ? new Date() : null,
      })
      .returning();
  } catch (error) {
    if (isUniqueViolation(error)) {
      return { index, name: item.name, success: false, error: `A product with a matching URL slug ("${slug}") already exists.` };
    }
    throw error;
  }
  const variantErrors: string[] = [];
  // (a category written as a path already holds the subcategory as a folder; the old comma list is only for a plain category name)
  if (subcategory && splitCategoryPath(item.category).length === 1) {
    // The product is already saved: a failure here must not fail the row, only be reported.
    const listed = await addSubcategory(category.id, subcategory).catch((error) => {
      console.error("product.import: subcategory list not updated", error);
      return false;
    });
    if (!listed) variantErrors.push(`Subcategory "${subcategory}" was saved on the product but could not be added to the category's list; add it under Collections.`);
  }
  const images: ImageJob[] = [];
  // A product sold in several colours keeps each colour's photos with that colour (the shop shows them when the colour is picked).
  const multiColour = new Set(item.variants.map((variant) => variant.color.trim().toLowerCase())).size > 1;
  for (let variantIndex = 0; variantIndex < item.variants.length; variantIndex++) {
    const variant = item.variants[variantIndex];
    let variantId: string | undefined;
    try {
      const [inserted] = await db.insert(productVariants).values({
        productId: productRow.id,
        name: variant.name || item.name,
        sku: variant.sku,
        color: variant.color,
        size: variant.size || null,
        fabric: variant.fabric || null,
        gtin: variant.gtin || null,
        price: variant.price,
        compareAtPrice: variant.compareAtPrice ?? null,
        stockQuantity: variant.stockQuantity ?? 0,
        lowStockThreshold: variant.lowStockThreshold ?? 3,
        isDefault: variant.isDefault ?? variantIndex === 0,
        status: "active",
      }).returning({ id: productVariants.id });
      variantId = inserted?.id;
    } catch (error) {
      if (isUniqueViolation(error)) {
        variantErrors.push(`SKU "${variant.sku}" is already in use.`);
      } else {
        throw error;
      }
    }

    // Images are only ever stored at the product level today (no per-variant gallery yet), so
    // every variant's images are flattened into one shared gallery here. `order` is offset by
    // variant index so two variants both listing order:0 don't collide in the flattened sequence.
    // `isPrimary` is deliberately NOT copied through yet — see below, exactly one image across the
    // whole flattened set gets marked primary, not one per variant.
    for (const image of variant.images ?? []) {
      images.push({
        file: image.file,
        isPrimary: Boolean(image.isPrimary),
        order: variantIndex * 100 + (image.order ?? 0),
        alt: image.alt || `${item.name} — ${variant.color}`,
        variantId: multiColour ? variantId : undefined,
      });
    }
  }

  // The size meant to be the default may be the one that could not be saved (its code was taken), or none or several were marked: exactly one is kept.
  await ensureDefaultSize(productRow.id);

  // Exactly one image should end up primary for the product overall: the images route unsets any
  // existing primary flag every time a new one is uploaded as primary, so naively forwarding each
  // variant's own isPrimary:true would just leave whichever image uploads *last* as the winner.
  // Prefer whichever image the JSON explicitly marked primary (in flattened order); otherwise fall
  // back to the very first image.
  images.sort((a, b) => a.order - b.order);
  const explicitPrimaryIndex = images.findIndex((image) => image.isPrimary);
  const primaryIndex = explicitPrimaryIndex === -1 ? 0 : explicitPrimaryIndex;
  images.forEach((image, i) => {
    image.isPrimary = i === primaryIndex;
  });

  return {
    index,
    name: item.name,
    success: true,
    productId: productRow.id,
    images: images.length ? images : undefined,
    variantErrors: variantErrors.length ? variantErrors : undefined,
  };
}

