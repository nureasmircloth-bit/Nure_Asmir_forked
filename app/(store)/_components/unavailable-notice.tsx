"use client";

import { useEffect, useState } from "react";

/** Shown at the top of a collection or New arrivals when the visitor came from the address of a product that is gone (?notice=unavailable). */
export function UnavailableNotice() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const url = new URL(window.location.href);
    if (url.searchParams.get("notice") !== "unavailable") return;
    setOpen(true);
    url.searchParams.delete("notice");
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }, []);
  if (!open) return null;
  return (
    <div className="unavailable-notice" role="status">
      <p>
        <strong>That piece is currently not available.</strong> Here is what we have right now.
      </p>
      <button type="button" aria-label="Close this message" onClick={() => setOpen(false)}>
        ×
      </button>
    </div>
  );
}
