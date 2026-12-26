"use client";

import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { LOADER_EVENT } from "@/lib/loader-events";

/**
 * Shows that a tap has been received: a thin gold line across the top at once, and a round spinner over the page a moment later (a tenth of a
 * second, so a page that opens instantly does not flash). It starts for a tap on any link (picture, card, tab, menu), and for a button that
 * says so through lib/loader-events (Buy it now, search, filters and sorting while the new results load). It ends when the address changes
 * or the button's work is done, and never runs longer than 12 seconds.
 */
export function ClickLoader() {
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const [phase, setPhase] = useState<"idle" | "bar" | "spin">("idle");
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  // A spinner started by a button (filters) is ended by that button, not by the address changing: the filter writes its choice into the address at once.
  const byButton = useRef(false);
  const waiting = useRef(0); // how many button jobs are running; the spinner stays until the last one ends
  const lastPath = useRef(pathname);

  const stop = () => {
    timers.current.forEach(clearTimeout);
    timers.current = [];
    byButton.current = false;
    waiting.current = 0;
    setPhase("idle");
  };

  useEffect(() => {
    // the new page has arrived
    const moved = lastPath.current !== pathname;
    lastPath.current = pathname;
    if (byButton.current && !moved) return; // only the query changed (a filter): the button ends it
    stop();
  }, [pathname, search]);

  useEffect(() => {
    function waitForPage() {
      timers.current.forEach(clearTimeout);
      setPhase("bar");
      timers.current = [setTimeout(() => setPhase("spin"), 100), setTimeout(stop, 12000)]; // never left running if the page never comes
    }
    function onClick(event: MouseEvent) {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const link = (event.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!link || link.target === "_blank" || link.hasAttribute("download")) return;
      const url = new URL(link.href, window.location.href);
      if (url.origin !== window.location.origin || !/^https?:$/.test(url.protocol)) return;
      if (url.pathname === window.location.pathname && url.search === window.location.search) return; // same page or only a #section
      waitForPage();
    }
    function onSignal(event: Event) {
      const kind = (event as CustomEvent<string>).detail;
      if (kind === "navigate") {
        byButton.current = false; // a page is opening: the address changing ends it, whatever a button was doing before
        waiting.current = 0;
        waitForPage();
        return;
      }
      if (kind === "stop") {
        waiting.current = Math.max(0, waiting.current - 1);
        if (waiting.current === 0) stop();
        return;
      }
      waiting.current += 1;
      timers.current.forEach(clearTimeout);
      byButton.current = true;
      setPhase("spin");
      timers.current = [setTimeout(stop, 12000)];
    }
    window.addEventListener(LOADER_EVENT, onSignal);
    document.addEventListener("click", onClick, true); // capture: runs before the link's own handler cancels the browser's navigation
    return () => {
      document.removeEventListener("click", onClick, true);
      window.removeEventListener(LOADER_EVENT, onSignal);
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
