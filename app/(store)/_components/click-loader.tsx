"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";

/**
 * Shows that a tap on a picture, card, tab link or button that opens another page has been received: a thin gold line across the top at
 * once, and a small spinner over the page if the next page is slow (more than a third of a second). It ends when the address changes.
 */
export function ClickLoader() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const [phase, setPhase] = useState<"idle" | "bar" | "spin">("idle");
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);

  const stop = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    setPhase("idle");
  };

  useEffect(() => {
    // the new page has arrived
    // eslint-disable-next-line react-hooks/set-state-in-effect
    stop();
  }, [pathname, search]);

  useEffect(() => {
    function onClick(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link || link.target === "_blank" || link.hasAttribute("download")) return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin || !/^https?:$/.test(url.protocol)) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return; // same page or only a #section
      timers.current.forEach(clearTimeout);
      setPhase("bar");
      timers.current = [setTimeout(() => setPhase("spin"), 350), setTimeout(stop, 12000)]; // never left running if the page never comes
    }
    document.addEventListener("click", onClick, true); // capture: runs before the link's own handler cancels the browser's navigation
    return () => {
      document.removeEventListener("click", onClick, true);
      timers.current.forEach(clearTimeout);
    };
  }, []);

  if (phase === "idle") return null;
  return (
    <>
      <div className="click-bar" aria-hidden="true" />
      {phase === "spin" && (
        <div className="click-spin" role="status" aria-label="Loading">
          <i className="spinner" aria-hidden="true" />
        </div>
      )}
    </>
  );
}
