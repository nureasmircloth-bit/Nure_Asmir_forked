import { z } from "zod";
import { checkStockAlerts } from "@/lib/stock-alerts";
import { runInBackground } from "@/lib/background";
import { syncProductSearch } from "@/lib/search/algolia";
import { and, eq, ne } from "drizzle-orm";
import { db } from "@/db";
import { productVariants } from "@/db/schema";
import { getAdminUser } from "@/lib/auth/admin-auth";
import { auditLogEntry, requestIp } from "@/lib/admin/audit";
import { variantSnapshot } from "@/lib/admin/snapshots";
import { isUniqueViolation } from "@/lib/db/errors";
import { ensureDefaultSize } from "@/lib/default-size";
import { stockChangedMessage } from "@/lib/stock-edit";
import { zeroPriceProblem } from "@/lib/price-rule";

export const dynamic = "force-dynamic";

const updateSchema = z.object({
  name: z.string().min(1).optional(),
  sku: z.string().min(1).optional(),
  color: z.string().min(1).optional(),
  size: z.string().optional(),
  fabric: z.string().optional(),
  gtin: z.string().optional(),
  price: z.coerce.number().int().min(0).optional(),
  compareAtPrice: z.coerce.number().int().min(0).nullable().optional(),
  stockQuantity: z.coerce.number().int().min(0).optional(),
  /** The stock the screen showed when it was opened: the new number is refused if the stored one has moved since. */
  expectedStock: z.number().int().optional(),
  lowStockThreshold: z.coerce.number().int().min(0).optional(),
  isDefault: z.boolean().optional(),
  status: z.enum(["active", "archived"]).optional(),
});

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const admin = await getAdminUser();
  if (!admin) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;

  const parsed = updateSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return Response.json({ error: "Invalid variant payload." }, { status: 400 });
  const data = parsed.data;

  const [existing] = await db.select().from(productVariants).where(eq(productVariants.id, id)).limit(1);
  if (!existing) return Response.json({ error: "Variant not found." }, { status: 404 });

  const noPrice = await zeroPriceProblem(existing.productId, data.price);
  if (noPrice) return Response.json({ error: noPrice }, { status: 400 });

  const guardStock = data.stockQuantity !== undefined && data.expectedStock !== undefined;
  if (guardStock && existing.stockQuantity !== data.expectedStock) return Response.json({ error: stockChangedMessage(data.expectedStock!, existing.stockQuantity) }, { status: 409 });

  let row;
  try {
    [row] = await db
      .update(productVariants)
      .set({
        ...(data.name !== undefined ? { name: data.name } : {}),
        ...(data.sku !== undefined ? { sku: data.sku } : {}),
        ...(data.color !== undefined ? { color: data.color } : {}),
        ...(data.size !== undefined ? { size: data.size || null } : {}),
        ...(data.fabric !== undefined ? { fabric: data.fabric || null } : {}),
        ...(data.gtin !== undefined ? { gtin: data.gtin || null } : {}),
        ...(data.price !== undefined ? { price: data.price } : {}),
        ...(data.compareAtPrice !== undefined ? { compareAtPrice: data.compareAtPrice } : {}),
        ...(data.stockQuantity !== undefined ? { stockQuantity: data.stockQuantity } : {}),
        ...(data.lowStockThreshold !== undefined ? { lowStockThreshold: data.lowStockThreshold } : {}),
        ...(data.isDefault !== undefined ? { isDefault: data.isDefault } : {}),
        ...(data.status !== undefined ? { status: data.status } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(productVariants.id, id), guardStock ? eq(productVariants.stockQuantity, data.expectedStock!) : undefined))
      .returning();
  } catch (error) {
    if (isUniqueViolation(error)) {
      return Response.json({ error: `SKU "${data.sku}" is already in use — choose a different one.` }, { status: 409 });
    }
    throw error;
  }

  if (!row) {
    const [now] = await db.select({ stock: productVariants.stockQuantity }).from(productVariants).where(eq(productVariants.id, id)).limit(1);
    return Response.json({ error: now && guardStock ? stockChangedMessage(data.expectedStock!, now.stock) : "Variant not found." }, { status: now ? 409 : 404 });
  }

  // Exactly one active default size per product: making this one the default demotes the others; un-choosing or hiding it promotes another.
  if (data.isDefault === true) await db.update(productVariants).set({ isDefault: false }).where(and(eq(productVariants.productId, existing.productId), ne(productVariants.id, id)));
  if (data.isDefault !== undefined || data.status !== undefined) await ensureDefaultSize(existing.productId);

  await auditLogEntry({ actorEmail: admin.email, action: "variant.update", entityType: "variant", entityId: id, detail: data, before: variantSnapshot(existing), after: row ? variantSnapshot(row) : undefined, source: "admin", ip: requestIp(request) });

  runInBackground(syncProductSearch(existing.productId), "syncProductSearch");
  runInBackground(checkStockAlerts([id]), "checkStockAlerts");

  return Response.json({ variant: row });
}

export async function DELETE(request: Request, context: { params: Promise<{ id: string }> }) {
  const admin = await getAdminUser();
  if (!admin) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;

  const [existing] = await db.select().from(productVariants).where(eq(productVariants.id, id)).limit(1);
  if (!existing) return Response.json({ error: "Variant not found." }, { status: 404 });

  const [row] = await db
    .update(productVariants)
    .set({ status: "archived", updatedAt: new Date() })
    .where(eq(productVariants.id, id))
    .returning();

  await ensureDefaultSize(existing.productId);

  await auditLogEntry({ actorEmail: admin.email, action: "variant.archive", entityType: "variant", entityId: id, before: variantSnapshot(existing), after: row ? variantSnapshot(row) : undefined, source: "admin", ip: requestIp(request) });

  runInBackground(syncProductSearch(existing.productId), "syncProductSearch");

  return Response.json({ ok: true, variant: row });
}
