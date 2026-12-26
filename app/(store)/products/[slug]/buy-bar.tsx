"use client";

import { useEffect, useState, type RefObject } from "react";
import { Price } from "../../_components/currency";
import { Portal } from "../../_components/portal";

/**
 * Phones only: the price and an "Add to bag" button fixed above the bottom menu for as long as the page's own button is off the screen
 * (the photo fills the first screen, and the long details push the button away again further down).
 */
export function BuyBar({ button, price, size, chooses, disabled, busy, onAdd }: { button: RefObject<HTMLButtonElement | null>; price: number; size?: string; /** a size still has to be picked */ chooses: boolean; disabled: boolean; busy: boolean; onAdd: () => void }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const target = button.current;
    if (!target) return;
    const watcher = new IntersectionObserver(([entry]) => setShown(!entry.isIntersecting), { rootMargin: "0px 0px -76px 0px" }); // under the bottom menu counts as off the screen
    watcher.observe(target);
    return () => watcher.disconnect();
  }, [button]);

  if (!shown) return null;
  return (
    <Portal>
      <div className="buy-bar">
        <p>
          <strong>
            <Price amount={price} />
          </strong>
          {size && <span>Size {size}</span>}
        </p>
        <button type="button" disabled={disabled} aria-busy={busy} onClick={onAdd}>
          {busy ? <i className="spinner spinner-light" aria-label="Adding" /> : chooses ? "Choose a size" : "Add to bag"}
        </button>
      </div>
    </Portal>
  );
}
