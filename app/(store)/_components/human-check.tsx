"use client";

import Script from "next/script";
import { useCallback, useEffect, useRef, useState } from "react";

type TurnstileApi = {
  render: (box: HTMLElement, options: Record<string, unknown>) => string | undefined;
  reset: (id: string) => void;
  remove: (id: string) => void;
};
const api = () => (window as Window & { turnstile?: TurnstileApi }).turnstile;

/**
 * Cloudflare's "I am human" box (Turnstile), drawn and refreshed deliberately: an answer is good for ONE request and for five minutes, so the
 * box starts again whenever the answer expires, fails, or was used up (`round` goes up). `onToken` gets the answer, or "" while there is none.
 */
export function HumanCheck({ siteKey, round, onToken }: { siteKey: string; round: number; onToken: (token: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const widget = useRef<string | null>(null);
  const report = useRef(onToken);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    report.current = onToken;
  }, [onToken]);

  const draw = useCallback(() => {
    const turnstile = api();
    if (!turnstile || !box.current || widget.current) return;
    setFailed(false);
    widget.current =
      turnstile.render(box.current, {
        sitekey: siteKey,
        callback: (token: string) => {
          setFailed(false);
          report.current(token);
        },
        "expired-callback": () => {
          report.current("");
          if (widget.current) api()?.reset(widget.current);
        },
        "timeout-callback": () => {
          report.current("");
          if (widget.current) api()?.reset(widget.current);
        },
        "error-callback": () => {
          report.current("");
          setFailed(true);
          return true; // Cloudflare tries again by itself
        },
      }) ?? null;
  }, [siteKey]);

  // Coming back to the page: the script is already there, so nothing would call onReady for a fresh box. Leaving takes the old box away.
  useEffect(() => {
    draw();
    return () => {
      if (widget.current) api()?.remove(widget.current);
      widget.current = null;
    };
  }, [draw]);

  useEffect(() => {
    if (!round) return;
    report.current("");
    if (widget.current) api()?.reset(widget.current);
  }, [round]);

  return (
    <div className="human-check">
      <Script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" strategy="afterInteractive" onReady={draw} onError={() => setFailed(true)} />
      <div ref={box} />
      {failed && <small role="alert">The “I am human” check could not load. Please check your connection (or switch off an ad blocker for this page) and reload.</small>}
    </div>
  );
}
