import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { siteSettings } from "@/db/schema";
import { getAdminUser } from "@/lib/auth/admin-auth";
import { auditLogEntry } from "@/lib/admin/audit";

export const dynamic = "force-dynamic";

const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/).or(z.literal(""));
const schema = z.object({ bg: hex, text: hex, accent: hex });

/** Saves the three colours of the home page's closing "Tailoring for the few" section ("" = back to the built-in look). Applies at once. */
export async function POST(request: Request) {
  const admin = await getAdminUser();
  if (!admin) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return Response.json({ error: "Colours must look like #1a1a1a." }, { status: 400 });
  const values = { atelierBgColor: parsed.data.bg, atelierTextColor: parsed.data.text, atelierAccentColor: parsed.data.accent };
  const [updated] = await db.update(siteSettings).set(values).where(eq(siteSettings.id, "store")).returning({ id: siteSettings.id });
  if (!updated) await db.insert(siteSettings).values({ id: "store", ...values });
  await auditLogEntry({ actorEmail: admin.email, action: "settings.atelier", entityType: "settings", entityId: "store", detail: values });
  return Response.json({ ok: true });
}
