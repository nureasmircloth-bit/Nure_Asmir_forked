// The tools that ADD products (permission “products:write”). Two steps, so nothing is saved by surprise: prepare_products only shows what would be made and hands out a one-use
// confirmation for exactly those rows; create_products saves the SAME rows, as hidden drafts, only with that confirmation (lib/mcp/guards.ts). The pictures are not part of it: the
// owner drops them in the admin, matched by the file names written in the rows, and publishes. Nothing that already exists can be changed or deleted from here.
//
// What the confirmation does and does not do: it makes the preview impossible to skip or reuse, and ties the save to the previewed rows. It cannot prove that a person read the preview.
// That is what the assistant is told to ask the owner, and in the end the owner's own Publish click is the approval: everything stays hidden until then.

import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/db";
import { pendingPictures, productImages, productVariants, products } from "@/db/schema";
import { auditLogEntry } from "@/lib/admin/audit";
import { runInBackground } from "@/lib/background";
import { syncProductSearch } from "@/lib/search/algolia";
import { newObjectKey, putObject } from "@/lib/storage";
import { fetchPicture } from "./fetch-picture";
import { createDrafts, shopProblems } from "@/lib/import/create-from-sheet";
import { digestOf, MAX_PRODUCTS, previewOf, readRows } from "@/lib/import/sheet-rows";
import { DAILY_LIMIT, issueConfirmation, redeemConfirmation, releaseQuota, reserveQuota } from "./guards";
import { ADD_PICTURES_INPUT, CREATE_INPUT, PREPARE_INPUT, WAITING_INPUT } from "./product-tool-schemas";
import { ToolInputError, type ToolDef } from "./protocol";

/** Where the owner drops the pictures (the admin site's own address, from the site settings). */
const picturesPage = () => `${(process.env.NEXT_PUBLIC_ADMIN_URL || "https://admin.nureasmir.com").replace(/\/+$/, "")}/admin/products/new-pictures`;

/** How many products one page of products_waiting_for_pictures holds. */
const WAITING_PAGE = 20;

/** The rows from the arguments (a list of objects, at least one). */
function rowsOf(args: Record<string, unknown>): unknown[] {
  const rows = args.rows;
  if (!Array.isArray(rows) || rows.length === 0) throw new ToolInputError("“rows” must be a list with at least one row.");
  return rows;
}

/** Reads and checks the rows the way the upload does, then against the shop. */
async function check(rows: unknown[]) {
  const { parsed, problems } = readRows(rows);
  const shop = parsed.products.length ? await shopProblems(parsed.products) : { problems: [], newCategories: [] };
  const all = [...problems, ...shop.problems];
  const preview = previewOf(parsed.products);
  if (preview.totals.products > MAX_PRODUCTS) all.push(`That is ${preview.totals.products} products; at most ${MAX_PRODUCTS} can be added in one call. Send them in groups.`);
  return { parsed, preview, problems: all, newCategories: shop.newCategories };
}

/** Tool: show what would be created, without saving anything. */
const prepareProducts: ToolDef = {
  name: "prepare_products",
  title: "Preview new products",
  description:
    "Checks rows for NEW products exactly as the owner's Excel upload would, and shows what the shop would get: each product page with its colours, the price, stock and code of every size, " +
    "the categories that would be made and the pictures to add. NOTHING is saved. If it says ready, show the preview to the owner and ask whether to add them; only if they agree, call create_products with the same rows and the confirmation.",
  scope: "products:write",
  inputSchema: PREPARE_INPUT as unknown as Record<string, unknown>,
  async run(args, ctx) {
    const { parsed, preview, problems, newCategories } = await check(rowsOf(args));
    const ready = problems.length === 0 && parsed.products.length > 0;
    // Products with no price in the rows are shown as “Price on request”. Naming them lets the owner catch a forgotten price before anything is saved.
    const priceOnRequest = preview.products.filter((product) => product.priceOnRequest).map((product) => product.name);
    return {
      ready,
      problems,
      ...(ready ? { confirm: await issueConfirmation(ctx.tokenId, await digestOf(parsed.products)) } : {}),
      ...(priceOnRequest.length ? { productsWithoutPrice: priceOnRequest, warning: `${priceOnRequest.length} product${priceOnRequest.length === 1 ? "" : "s"} ha${priceOnRequest.length === 1 ? "s" : "ve"} NO price and will show “Price on request” on the shop. Read these names to the owner and ask whether that is intended or a forgotten price; only continue if they say it is intended.` } : {}),
      newCategoriesThatWillBeMade: newCategories,
      preview,
      next: ready
        ? "Show this preview to the owner and ask whether to add these products. If they agree, call create_products with exactly the same rows and the confirm value (it works once, for these rows, for 30 minutes). The products are saved as hidden drafts; the owner adds the pictures and publishes them in the admin."
        : "Fix the problems and call prepare_products again. Nothing was saved.",
    };
  },
};

/** Tool: save the previewed products as hidden drafts. */
const createProducts: ToolDef = {
  name: "create_products",
  title: "Add the previewed products",
  description:
    "Saves the products you just previewed with prepare_products, as HIDDEN DRAFTS, and remembers which pictures each one waits for. Needs the same rows and the one-use confirmation from the preview; " +
    "call it only after the owner has agreed to the preview. Products that already exist cannot be changed. The owner adds the pictures at the admin's “Pictures for new products” page and publishes them.",
  scope: "products:write",
  readOnly: false,
  inputSchema: CREATE_INPUT as unknown as Record<string, unknown>,
  async run(args, ctx) {
    const rows = rowsOf(args);
    const { parsed, preview, problems } = await check(rows);
    if (problems.length) throw new ToolInputError(`These rows cannot be added yet, nothing was saved: ${problems.slice(0, 12).join(" | ")}`);
    // The confirmation is used up here, in one atomic step: it must be this token's, made for exactly these rows, not used and not expired.
    if (!(await redeemConfirmation(ctx.tokenId, String(args.confirm ?? "").trim(), await digestOf(parsed.products)))) {
      throw new ToolInputError("The confirmation is wrong, was already used, has expired, or belongs to other rows. Call prepare_products again with these rows, show the owner the preview and use the new confirm value. Nothing was saved.");
    }
    const day = await reserveQuota(preview.totals.products);
    if (!day) throw new ToolInputError(`Assistants can add ${DAILY_LIMIT} products a day and today's room is used up (or too little is left for ${preview.totals.products}). Nothing was saved; try again tomorrow.`);

    let results;
    try {
      results = await createDrafts(parsed.products, ctx.label);
    } catch (error) {
      await releaseQuota(day, preview.totals.products).catch(() => undefined);
      throw error;
    }
    const made = results.filter((result) => result.ok);
    const deferred = results.filter((result) => result.deferred);
    await releaseQuota(day, preview.totals.products - made.length).catch(() => undefined); // room for the products that were not made goes back
    const pictures = made.reduce((sum, result) => sum + result.picturesWaiting, 0);
    return {
      added: made.length,
      failed: results.length - made.length - deferred.length,
      ...(deferred.length ? { notAddedYet: deferred.map((result) => result.name) } : {}),
      products: results,
      picturesWaiting: pictures,
      next:
        (deferred.length
          ? `${deferred.length} product${deferred.length === 1 ? " was" : "s were"} NOT added because this call was already big (${deferred.map((result) => result.name).slice(0, 8).join(", ")}${deferred.length > 8 ? ", …" : ""}). Nothing of them was saved: call prepare_products again with only those rows, show the owner the preview and use the new confirm value. `
          : "") +
        (made.length
          ? `Tell the owner: ${made.length} product${made.length === 1 ? " is" : "s are"} saved as hidden drafts. They are not on the website yet. Add the pictures (${pictures} file name${pictures === 1 ? " is" : "s are"} waiting) by dragging them onto ${picturesPage()}, then publish.`
          : "Nothing was added; see the messages."),
    };
  },
};

/** Tool: which new products still wait for pictures, and the file names expected. */
const waitingForPictures: ToolDef = {
  name: "products_waiting_for_pictures",
  title: "Products waiting for pictures",
  description: "The products assistants added that still wait for pictures, with the picture file names the owner has to drop at the admin's “Pictures for new products” page, 20 products a page. Use it to tell the owner exactly which files are missing; ask for the next page while the answer says hasMore.",
  scope: "catalog:read",
  inputSchema: WAITING_INPUT as unknown as Record<string, unknown>,
  async run(args) {
    const page = typeof args.page === "number" ? args.page : 1;
    // The products to show on this page (a stable order: name, then id), taken before their pictures are looked up, so a product is never split between two pages.
    const waiting = await db
      .selectDistinct({ id: products.id, name: products.name, status: products.status })
      .from(pendingPictures)
      .innerJoin(products, eq(products.id, pendingPictures.productId))
      .orderBy(products.name, products.id)
      .limit(WAITING_PAGE + 1)
      .offset((page - 1) * WAITING_PAGE);
    const shown = waiting.slice(0, WAITING_PAGE);
    const files = shown.length
      ? await db.select({ productId: pendingPictures.productId, file: pendingPictures.fileName, sortOrder: pendingPictures.sortOrder }).from(pendingPictures).where(inArray(pendingPictures.productId, shown.map((row) => row.id))).orderBy(pendingPictures.sortOrder, pendingPictures.fileName)
      : [];
    return {
      addPicturesHere: picturesPage(),
      page,
      hasMore: waiting.length > WAITING_PAGE,
      products: shown.map((row) => ({ product: row.name, status: row.status, filesWaiting: files.filter((file) => file.productId === row.id).map((file) => file.file) })),
    };
  },
};

/**
 * Tool: put pictures on a product from the waiting list. Only the file names the owner already agreed to (the ones in the rows that were previewed and confirmed) can be answered, so
 * this adds nothing new to a product: the picture's description, colour, main-picture flag and order all come from the waiting entry. The pictures are downloaded from the https
 * address given, checked as real pictures, and saved like the admin page saves them, except that no smaller copies are made here (a Worker cannot resize pictures): the original is
 * kept and shown. A product that is hidden stays hidden: the owner still publishes.
 */
const addWaitingPictures: ToolDef = {
  name: "add_waiting_pictures",
  title: "Add pictures to a product",
  description:
    "Adds pictures to ONE product that is waiting for them. Use products_waiting_for_pictures first to see the exact file names; then give, for each file name, the https address of that picture (JPG, PNG, WebP, AVIF or GIF, up to 8 MB; up to 8 pictures per call). " +
    "Only waiting file names are accepted, so this never adds a picture the owner did not expect. The description, colour, main picture and order come from the waiting list. Hidden products stay hidden: tell the owner to check and publish. " +
    "The pictures are stored as they are (no smaller copies), so send pictures already sized for the web, about 1200 to 2000 px on the long side.",
  scope: "products:pictures",
  readOnly: false,
  inputSchema: ADD_PICTURES_INPUT as unknown as Record<string, unknown>,
  async run(args, ctx) {
    const wanted = String(args.product ?? "").trim();
    const list = Array.isArray(args.pictures) ? (args.pictures as Array<{ fileName?: unknown; url?: unknown }>) : [];
    if (!wanted) throw new ToolInputError("“product” is required.");
    if (list.length === 0 || list.length > 8) throw new ToolInputError("Send between 1 and 8 pictures per call.");
    const matches = await db.select({ id: products.id, name: products.name, status: products.status }).from(products).where(sql`lower(${products.slug}) = ${wanted.toLowerCase()} or lower(${products.name}) = ${wanted.toLowerCase()}`).limit(2);
    if (matches.length === 0) throw new ToolInputError(`No product is called “${wanted}”. Use the name or web address name shown by products_waiting_for_pictures.`);
    if (matches.length > 1) throw new ToolInputError(`More than one product matches “${wanted}”. Use its web address name (slug).`);
    const product = matches[0];
    const waiting = await db.select().from(pendingPictures).where(eq(pendingPictures.productId, product.id)).orderBy(pendingPictures.sortOrder, pendingPictures.fileName);
    if (waiting.length === 0) throw new ToolInputError(`“${product.name}” is not waiting for any pictures.`);
    const sizes = await db.select({ id: productVariants.id, color: productVariants.color }).from(productVariants).where(and(eq(productVariants.productId, product.id), eq(productVariants.status, "active"))).orderBy(desc(productVariants.isDefault), productVariants.createdAt);

    const results: Array<{ file: string; ok: boolean; message?: string }> = [];
    const used = new Set<string>();
    for (const item of list) {
      const fileName = typeof item.fileName === "string" ? item.fileName.trim() : "";
      const entry = waiting.find((row) => row.fileName.toLowerCase() === fileName.toLowerCase() && !used.has(row.id));
      if (!entry) {
        results.push({ file: fileName, ok: false, message: `Not on the waiting list for this product. Waiting: ${waiting.filter((row) => !used.has(row.id)).map((row) => row.fileName).join(", ") || "nothing"}.` });
        continue;
      }
      used.add(entry.id);
      try {
        const { bytes, contentType } = await fetchPicture(String(item.url ?? ""));
        const key = newObjectKey("products", contentType);
        await putObject(key, bytes, contentType);
        // A colour's pictures belong to that colour's first active size, looked up now (as the admin page does), so a size removed in the meantime never leaves a picture pointing at nothing.
        const variantId = entry.color ? (sizes.find((size) => size.color === entry.color)?.id ?? null) : null;
        if (entry.isPrimary) await db.update(productImages).set({ isPrimary: false }).where(eq(productImages.productId, product.id));
        const [row] = await db.insert(productImages).values({ productId: product.id, variantId, r2Key: key, altText: entry.altText, contentType, byteSize: bytes.byteLength, sortOrder: entry.sortOrder, isPrimary: entry.isPrimary }).returning({ id: productImages.id });
        await db.delete(pendingPictures).where(and(eq(pendingPictures.id, entry.id), eq(pendingPictures.productId, product.id)));
        await auditLogEntry({ actorEmail: `AI assistant: ${ctx.label}`, action: "image.create", entityType: "product", entityId: product.id, detail: { imageId: row.id, altText: entry.altText, fromWaitingList: entry.id, file: entry.fileName, token: ctx.label }, source: `ai: ${ctx.label}` }).catch((error) => console.error("mcp picture history entry failed", error));
        results.push({ file: entry.fileName, ok: true });
      } catch (error) {
        if (!(error instanceof ToolInputError)) console.error("mcp picture failed", error);
        results.push({ file: entry.fileName, ok: false, message: error instanceof ToolInputError ? error.message : "The picture could not be saved. Nothing was changed for it; try again." });
      }
    }
    const added = results.filter((result) => result.ok).length;
    if (added) runInBackground(syncProductSearch(product.id), "syncProductSearch");
    const stillWaiting = waiting.length - added;
    return {
      product: product.name,
      status: product.status,
      added,
      failed: results.length - added,
      results,
      stillWaiting,
      next: added
        ? `${added} picture${added === 1 ? "" : "s"} added to “${product.name}”. ${stillWaiting ? `${stillWaiting} more still wait. ` : "Nothing more is waiting. "}${product.status === "published" ? "It is already on the website; the pictures show within about ten minutes." : "It is still hidden: tell the owner to check it in the admin and publish it."}`
        : "No picture was added; see the messages.",
    };
  },
};

/** The tools that add products, in the order they are used. */
export const productTools: ToolDef[] = [prepareProducts, createProducts, waitingForPictures, addWaitingPictures];
