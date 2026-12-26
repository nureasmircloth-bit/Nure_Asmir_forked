import { z } from "zod";
import { reserveLookup, requestIp } from "@/lib/auth/rate-limit";
import { askToJoin } from "@/lib/newsletter";
import { isPracticeRequest } from "@/lib/practice-context";
import { verifyTurnstileToken } from "@/lib/turnstile";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  email: z.string().trim().toLowerCase().email().max(200),
  firstName: z.string().trim().max(120).optional(),
  turnstileToken: z.string().max(4096).optional(),
});

/** The human check is asked for only when BOTH of its keys are set: without the public one the page has no box to show. */
const needsHumanCheck = () => !isPracticeRequest() && Boolean(process.env.TURNSTILE_SECRET_KEY && process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY);

/** Newsletter box: sends a confirmation e-mail. The address joins the list only through the link in it (see /api/newsletter/confirm). */
export async function POST(request: Request) {
  let json: unknown;
  try {
    json = await request.json();
  } catch {
    return Response.json({ error: "Invalid request body." }, { status: 400 });
  }

  const parsed = bodySchema.safeParse(json);
  if (!parsed.success) {
    return Response.json({ error: "Enter a valid email address." }, { status: 400 });
  }

  const ip = requestIp(request);
  const guard = await reserveLookup("newsletter", ip); // never given back: every sign-up can cost an e-mail
  if (!guard.allowed) return Response.json({ error: "Too many sign-ups from here. Please try again in 15 minutes." }, { status: 429 });

  const { email, firstName, turnstileToken } = parsed.data;
  if (needsHumanCheck() && !(await verifyTurnstileToken(turnstileToken, ip))) {
    return Response.json({ error: "Please wait for the “I am human” check below, then press Subscribe again." }, { status: 400 });
  }

  if ((await askToJoin(email, firstName)) === "unsent") {
    return Response.json({ error: "We could not send the confirmation email just now. Please try again later." }, { status: 503 });
  }
  return Response.json({ ok: true, message: "Almost done: open the email we just sent you and confirm. (Already on the list? Then there is nothing to do.)" }, { status: 202 });
}
