import type { Metadata } from "next";
import { verifyNewsletterConfirmToken } from "@/lib/unsubscribe";
import { StoreFooter } from "../../_components/store-footer";
import { ConfirmButton } from "./confirm-button";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Confirm your email", robots: { index: false, follow: false } };

/** Opened from the confirmation e-mail. Opening it changes nothing (mail programs open links by themselves to scan them): joining needs the button. */
export default async function ConfirmNewsletterPage({ searchParams }: { searchParams: Promise<{ e?: string | string[]; t?: string | string[] }> }) {
  const params = await searchParams;
  const e = typeof params.e === "string" ? params.e : "";
  const t = typeof params.t === "string" ? params.t : "";
  const valid = Boolean(e) && Boolean(t) && (await verifyNewsletterConfirmToken(e, t));
  return (
    <main>
      <article className="content-page">
        <header>
          <p className="eyebrow">Email list</p>
          <h1>Join our list</h1>
          {valid ? <p>Send new arrivals and offers to <strong>{e}</strong>? You can unsubscribe at any time.</p> : <p>This link is not valid. Please sign up again in the box at the bottom of the page.</p>}
        </header>
        {valid && <ConfirmButton email={e} token={t} />}
      </article>
      <StoreFooter />
    </main>
  );
}
