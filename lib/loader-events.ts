// A way for any part of the storefront to say "something is loading after a tap" (the round spinner over the page, see ClickLoader).
// Links are noticed by the loader itself; use these for a tap that does not follow a link: a button that goes to another page with the
// router, or one that asks the server for new results (filters, sorting).

export const LOADER_EVENT = "na-loader";

export function startLoader(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(LOADER_EVENT, { detail: "start" }));
}

export function stopLoader(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(LOADER_EVENT, { detail: "stop" }));
}

/** For a button that opens another page with the router: the spinner ends as soon as the address changes, also when only its ?query does (a second search).
 * Nothing starts when the address is the one already open, because it would never change. */
export function startNavigationLoader(target: string): void {
  if (typeof window === "undefined") return;
  const url = new URL(target, window.location.href);
  if (url.pathname === window.location.pathname && url.search === window.location.search) return;
  window.dispatchEvent(new CustomEvent(LOADER_EVENT, { detail: "navigate" }));
}

/** fetch() that shows the round spinner while it waits. */
export async function trackedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  startLoader();
  try {
    return await fetch(input, init);
  } finally {
    stopLoader();
  }
}
