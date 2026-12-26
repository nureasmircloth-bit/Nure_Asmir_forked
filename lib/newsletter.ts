import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { subscribers } from "@/db/schema";
import { siteOrigin } from "@/lib/brand";
import { sendCustomEmail } from "@/lib/email/resend";
import { emailAllowance } from "@/lib/email/transport";
import { customEmailHtml } from "@/lib/messages";
import { isPracticeRequest } from "@/lib/practice-context";
import { newsletterConfirmUrl } from "@/lib/unsubscribe";

/** The same address is not written to again within this time, however often it is typed in. */
export const CONFIRM_RESEND_MS = 15 * 60_000;
/** The free e-mail allowance is shared with order messages, which matter more: the last few of the day are kept for them. */
export const EMAILS_KEPT_FOR_ORDERS = 25;

/**
 * Someone typed this address into the newsletter box. Nobody is put on the list for that: the address gets an e-mail with a link, and only
 * pressing the button behind the link joins it. "ok" is also the answer for an address that is already on the list (or was just written to),
 * so the box cannot be used to find out who is a customer. "unsent" means the e-mail could not go out and nothing was changed.
 */
export async function askToJoin(email: string, firstName?: string): Promise<"ok" | "unsent"> {
  const now = new Date();
  const save = async (status: "pending" | "subscribed") => {
    const name = firstName || null;
    await db
      .insert(subscribers)
      .values({ email, firstName: name, source: "website", status, consentAt: now, createdAt: now, updatedAt: now })
      .onConflictDoUpdate({
        target: subscribers.email,
        set: { status, updatedAt: now, firstName: sql`coalesce(${name}, ${subscribers.firstName})` },
        setWhere: sql`${subscribers.status} <> 'subscribed'`,
      });
  };
  // The practice shop never sends a real e-mail, so there is nothing to confirm with.
  if (isPracticeRequest()) {
    await save("subscribed");
    return "ok";
  }

  const [known] = await db.select({ status: subscribers.status, updatedAt: subscribers.updatedAt }).from(subscribers).where(eq(subscribers.email, email)).limit(1);
  if (known?.status === "subscribed") return "ok";
  if (known?.status === "pending" && now.getTime() - known.updatedAt.getTime() < CONFIRM_RESEND_MS) return "ok";
  if ((await emailAllowance()).left <= EMAILS_KEPT_FOR_ORDERS) return "unsent";

  const url = await newsletterConfirmUrl(siteOrigin(), email);
  if (!url) return "unsent";
  const subject = "Please confirm your email address";
  const sent = await sendCustomEmail(
    email,
    subject,
    customEmailHtml({
      subject,
      body: "Thank you for your interest in Nure Asmir. Press the button to join our email list and hear about new arrivals and offers.\n\nIf you did not ask for this, simply ignore this message. You will not hear from us again.",
      buttonLabel: "Yes, add me to the list",
      buttonUrl: url,
    }),
  );
  if (!sent) return "unsent";
  await save("pending");
  return "ok";
}

/** The button behind the e-mailed link was pressed. Only an address that is waiting can join: an old link must not bring back someone who has since unsubscribed. */
export async function confirmJoin(email: string): Promise<boolean> {
  const now = new Date();
  const joined = await db
    .update(subscribers)
    .set({ status: "subscribed", consentAt: now, updatedAt: now })
    .where(sql`${subscribers.email} = ${email} and ${subscribers.status} = 'pending'`)
    .returning({ email: subscribers.email });
  if (joined.length) return true;
  const [row] = await db.select({ status: subscribers.status }).from(subscribers).where(eq(subscribers.email, email)).limit(1);
  return row?.status === "subscribed"; // pressed twice
}
