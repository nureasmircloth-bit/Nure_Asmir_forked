import { trackedFetch } from "@/lib/usage";
import { isPracticeRequest } from "@/lib/practice-context";
const VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

/** The site key the checkout page shows its human check with, or "" when orders need none: the check is on only when BOTH keys are set
 * (a page without the widget could never pass a server that asks for it), and never in the practice shop. */
export function orderCheckSiteKey(): string {
  if (isPracticeRequest() || !process.env.TURNSTILE_SECRET_KEY) return "";
  return process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";
}

/**
 * Verifies a Cloudflare Turnstile token server-side. If TURNSTILE_SECRET_KEY isn't set yet (the
 * admin hasn't created a Turnstile widget in their Cloudflare dashboard), this passes everything
 * through rather than blocking checkout — matches the same "best-effort, never break the core
 * flow over an optional integration" pattern used for GROQ_API_KEY elsewhere in this codebase.
 */
export async function verifyTurnstileToken(token: string | null | undefined, ip: string, options: { /** what to answer when Cloudflare itself cannot be reached */ whenUnreachable?: boolean } = {}): Promise<boolean> {
  const secret = process.env.TURNSTILE_SECRET_KEY;
  if (!secret) return true;
  if (!token) return false;

  try {
    const body = new URLSearchParams({ secret, response: token, remoteip: ip });
    const response = await trackedFetch("turnstile", VERIFY_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body });
    if (!response.ok) return options.whenUnreachable ?? false;
    const data = (await response.json().catch(() => null)) as { success?: boolean } | null;
    return Boolean(data?.success);
  } catch (error) {
    console.error("verifyTurnstileToken failed", error);
    return options.whenUnreachable ?? false;
  }
}
