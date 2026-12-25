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

/** fetch() that shows the round spinner while it waits. */
export async function trackedFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  startLoader();
  try {
    return await fetch(input, init);
  } finally {
    stopLoader();
  }
}
