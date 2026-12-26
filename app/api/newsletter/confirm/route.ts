import { z } from "zod";
import { confirmJoin } from "@/lib/newsletter";
import { verifyNewsletterConfirmToken } from "@/lib/unsubscribe";

export const dynamic = "force-dynamic";

const schema = z.object({ e: z.string().trim().email().max(200), t: z.string().trim().min(8).max(64) });

/** Puts an address on the e-mail list. The link in the confirmation e-mail carries a signature, so only the person who got that e-mail can do it. */
export async function POST(request: Request) {
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return Response.json({ error: "This link is not valid." }, { status: 400 });
  const email = parsed.data.e.toLowerCase();
  if (!(await verifyNewsletterConfirmToken(email, parsed.data.t))) return Response.json({ error: "This link is not valid." }, { status: 400 });
  if (!(await confirmJoin(email))) return Response.json({ error: "This link has already been used. Please sign up again at the bottom of any page." }, { status: 409 });
  return Response.json({ ok: true });
}
