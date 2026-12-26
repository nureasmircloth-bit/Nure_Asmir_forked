import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { paymentProofs } from "@/db/schema";
import { reviewPaymentProof } from "@/lib/payment-proofs";
import { getAdminUser } from "@/lib/auth/admin-auth";
import { getSignedObjectUrl } from "@/lib/storage";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const admin = await getAdminUser();
  if (!admin) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;

  const [proof] = await db.select().from(paymentProofs).where(eq(paymentProofs.id, id)).limit(1);
  if (!proof) return Response.json({ error: "Payment proof not found." }, { status: 404 });

  const url = await getSignedObjectUrl(proof.r2Key);
  return Response.json({ proof, url });
}

const updateSchema = z.object({
  status: z.enum(["pending", "approved", "rejected"]),
  reviewNote: z.string().optional(),
});

export async function PATCH(request: Request, context: { params: Promise<{ id: string }> }) {
  const admin = await getAdminUser();
  if (!admin) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const { id } = await context.params;

  const parsed = updateSchema.safeParse(await request.json().catch(() => ({})));
  if (!parsed.success) return Response.json({ error: "A valid status is required." }, { status: 400 });
  const { status, reviewNote } = parsed.data;

  const result = await reviewPaymentProof(id, status, admin.email, reviewNote);
  if (!result) return Response.json({ error: "Payment proof not found." }, { status: 404 });
  return Response.json(result);
}
