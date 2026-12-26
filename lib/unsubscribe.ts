/** Signed links for the email list (confirm and unsubscribe): the link proves it was made by us for that address, so nobody can sign up or unsubscribe a stranger.
 * The purpose is part of what is signed, so one kind of link can not be used as the other. */
const encoder = new TextEncoder();

async function sign(email: string, purpose: "unsubscribe" | "newsletter-confirm" = "unsubscribe"): Promise<string> {
  const secret = process.env.CRON_SECRET || process.env.ADMIN_SESSION_SECRET || "";
  if (!secret) return "";
  const key = await crypto.subtle.importKey("raw", encoder.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const bytes = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(`${purpose}:${email.toLowerCase()}`)));
  let hex = "";
  for (const byte of bytes) hex += byte.toString(16).padStart(2, "0");
  return hex.slice(0, 32);
}

export async function unsubscribeToken(email: string): Promise<string> {
  return sign(email);
}

export async function verifyUnsubscribeToken(email: string, token: string): Promise<boolean> {
  return sameToken(await sign(email), token);
}

function sameToken(expected: string, token: string): boolean {
  if (!expected || token.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ token.charCodeAt(i);
  return diff === 0;
}

export async function unsubscribeUrl(origin: string, email: string): Promise<string> {
  return `${origin}/unsubscribe?e=${encodeURIComponent(email)}&t=${await unsubscribeToken(email)}`;
}

export async function verifyNewsletterConfirmToken(email: string, token: string): Promise<boolean> {
  return sameToken(await sign(email, "newsletter-confirm"), token);
}

/** The link in the "please confirm" e-mail, or "" when the shop has no signing secret. */
export async function newsletterConfirmUrl(origin: string, email: string): Promise<string> {
  const token = await sign(email, "newsletter-confirm");
  return token ? `${origin}/newsletter/confirm?e=${encodeURIComponent(email)}&t=${token}` : "";
}
