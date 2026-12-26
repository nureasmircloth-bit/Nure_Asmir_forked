"use client";

import { startLoader } from "@/lib/loader-events";
import Image from "next/image";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import type { CatalogProduct, CatalogVariant } from "@/lib/commerce";
import { addCartItem, readCart, updateCartItemQuantity } from "@/lib/cart";
import { Price } from "../../_components/currency";
import { Portal } from "../../_components/portal";
import { BuyBar } from "./buy-bar";
import { SizeGuideLink } from "./size-guide";
import { sizeLabel } from "@/lib/size-label";
import { track } from "@/lib/analytics";
import { whatsappMessageLink } from "@/lib/wa-link";

type Added = { variantId: string; variantName: string; price: number; inBag: number };

/** Renders variant selection controls, adds the selection to the cart and offers an undo action. */
export function ProductPurchase({
  product,
  colors,
  color,
  onColor,
  colorVariants,
  choosesSize,
  fixedSize,
  selected,
  onSize,
  whatsappNumber,
  whatsappChatUrl,
  deliveryText,
  productUrl,
  promise,
}: {
  product: CatalogProduct;
  colors: string[];
  color: string;
  onColor: (color: string) => void;
  colorVariants: CatalogVariant[];
  /** True when there is a real choice of sizes. A product with one size (or none) never asks. */
  choosesSize: boolean;
  /** The only size, shown as plain text ("One size"), when there is nothing to choose. */
  fixedSize?: string;
  /** The chosen variant, or null while a size still has to be picked. */
  selected: CatalogVariant | null;
  onSize: (variantId: string) => void;
  whatsappNumber: string;
  whatsappChatUrl: string;
  deliveryText: string;
  productUrl: string;
  /** One line under the buttons: how to pay, what delivery costs, exchanges (from Settings). */
  promise: string;
}) {
  const router = useRouter();
  const sizeRow = useRef<HTMLDivElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const [message, setMessage] = useState("");
  const [needSize, setNeedSize] = useState(false);
  const [sizeToast, setSizeToast] = useState(false);
  const [added, setAdded] = useState<Added | null>(null);
  // idle → adding (a short spinner, so a tap is never ignored) → done (tick) → idle. While not idle, taps are ignored: no accidental 100.
  const [phase, setPhase] = useState<"idle" | "adding" | "done" | "buying">("idle");
  const timers = useRef<number[]>([]);

  useEffect(() => {
    const pending = timers.current;
    return () => pending.forEach((timer) => window.clearTimeout(timer));
  }, []);

  useEffect(() => {
    if (!added) return;
    const timer = window.setTimeout(() => setAdded(null), 8000);
    return () => window.clearTimeout(timer);
  }, [added]);

  const later = (fn: () => void, ms: number) => timers.current.push(window.setTimeout(fn, ms));

  function askForSize() {
    setNeedSize(true);
    setMessage("");
    // A clear pop-up as well as the red line under the sizes: a visitor who taps “Buy it now” with no size must see why nothing happened.
    setSizeToast(true);
    later(() => setSizeToast(false), 3500);
    const row = sizeRow.current;
    if (!row) return;
    const box = row.getBoundingClientRect();
    // Only move the page when the sizes are not already on screen (and below the sticky header).
    if (box.top < 80 || box.bottom > window.innerHeight - 40) row.scrollIntoView({ behavior: "smooth", block: "center" });
  }

  function add(buyNow = false) {
    if (phase !== "idle") return;
    if (!selected) {
      askForSize();
      return;
    }
    if (selected.available < 1) {
      setMessage("This option is currently sold out.");
      return;
    }
    const quantityBefore = readCart().find((item) => item.variantId === selected.id)?.quantity ?? 0;
    addCartItem({
      variantId: selected.id,
      productId: product.id,
      slug: product.slug,
      name: product.name,
      variantName: selected.name,
      sku: selected.sku,
      price: selected.price,
      quantity: 1,
      imageUrl: product.imageUrl,
      available: selected.available,
    });
    const quantityAfter = readCart().find((item) => item.variantId === selected.id)?.quantity ?? 0;
    if (quantityAfter === quantityBefore) {
      setMessage(`You already have the maximum available (${selected.available}) in your bag.`);
      return;
    }
    setMessage("");
    track("added_to_bag", { product: product.slug, price: selected.price, buy_now: buyNow });
    if (buyNow) {
      setPhase("buying"); // stays locked until the checkout replaces this page
      startLoader();
      router.push("/checkout");
      return;
    }
    setPhase("adding");
    later(() => {
      setPhase("done");
      setAdded({ variantId: selected.id, variantName: selected.name, price: selected.price, inBag: quantityAfter });
      later(() => setPhase("idle"), 1400);
    }, 450);
  }

  function undo() {
    if (!added) return;
    updateCartItemQuantity(added.variantId, added.inBag - 1);
    // Cancel the first addition's timers, so they can not unlock the buttons in the middle of a second addition's feedback.
    timers.current.forEach((timer) => window.clearTimeout(timer));
    timers.current = [];
    setAdded(null);
    setPhase("idle");
  }

  const allSoldOut = colorVariants.every((variant) => variant.available < 1);
  const choiceText = [colors.length > 1 ? `colour ${color}` : "", selected?.size ? `size ${selected.size}` : ""].filter(Boolean).join(", ");
  const askPrice = whatsappMessageLink(whatsappNumber, whatsappChatUrl, `Assalam o Alaikum. Could you tell me the price of ${product.name}${choiceText ? ` (${choiceText})` : ""}? ${productUrl}`);
  const askAbroad = whatsappMessageLink(whatsappNumber, whatsappChatUrl, `Assalam o Alaikum. I would like to order ${product.name}${choiceText ? ` (${choiceText})` : ""} from outside Pakistan. ${productUrl}`);
  const blocked = allSoldOut || phase !== "idle" || (selected !== null && selected.available < 1);

  return (
    <div className="purchase-block">
      {colors.length > 1 && (
        <>
          <div className="choice-row">
            <span>Colour</span>
            <strong>{color}</strong>
          </div>
          <div className="color-options">
            {colors.map((item) => (
              <button key={item} type="button" className={item === color ? "active" : ""} onClick={() => onColor(item)}>
                {item}
              </button>
            ))}
          </div>
        </>
      )}

      {choosesSize ? (
        <>
          <div className="choice-row">
            <span>Size</span>
            <span className="choice-row-end">
              {selected?.size && <strong>{sizeLabel(selected.size)}</strong>}
              <SizeGuideLink product={product} helpLink={whatsappMessageLink(whatsappNumber, whatsappChatUrl, `Assalam o Alaikum. Please help me choose my size for ${product.name}. ${productUrl}`)} />
            </span>
          </div>
          <div ref={sizeRow} className={`size-options${needSize && !selected ? " needs-size" : ""}`} role="radiogroup" aria-label="Size">
            {colorVariants.map((variant) => (
              <button
                key={variant.id}
                type="button"
                role="radio"
                aria-checked={selected?.id === variant.id}
                className={selected?.id === variant.id ? "active" : ""}
                disabled={variant.available < 1}
                onClick={() => {
                  onSize(variant.id);
                  setMessage("");
                  setNeedSize(false);
                }}
                title={variant.available < 1 ? "Sold out" : undefined}
              >
                {variant.size && sizeLabel(variant.size)}
              </button>
            ))}
          </div>
          {needSize && !selected && (
            <p className="size-hint">Please choose a size to continue.</p>
          )}
        </>
      ) : fixedSize ? (
        <div className="choice-row choice-row-plain">
          <span>Size</span>
          <strong>{fixedSize}</strong>
        </div>
      ) : null}

      {!product.priceOnRequest && !product.comingSoon && (selected && selected.available < 1 ? (
        <p className="stock-badge stock-badge-out">Sold out</p>
      ) : selected && selected.available < 5 ? (
        <p className="stock-badge stock-badge-low">Only {selected.available} left in stock</p>
      ) : allSoldOut ? (
        <p className="stock-badge stock-badge-out">Sold out</p>
      ) : null)}

      {product.comingSoon ? (
        <button className="add-button coming-soon" type="button" disabled>
          Coming soon
        </button>
      ) : product.priceOnRequest ? (
        <a className="add-button ask-price" href={askPrice} target="_blank" rel="noopener noreferrer" onClick={() => track("price_request", { product: product.slug })}>
          Ask for the price on WhatsApp
        </a>
      ) : (
        <>
        <button ref={addButton} className={`add-button${phase === "done" ? " is-done" : ""}`} type="button" disabled={blocked} onClick={() => add()} aria-busy={phase === "adding"}>
          {allSoldOut ? (
            "Sold out"
          ) : phase === "adding" ? (
            <span className="busy-label">
              <i className="spinner spinner-light" aria-hidden="true" /> Adding…
            </span>
          ) : phase === "done" ? (
            <span className="busy-label">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true">
                <path d="M5 12.5l4.5 4.5L19 7.5" />
              </svg>
              Added to bag
            </span>
          ) : (
            "Add to bag"
          )}
        </button>
        <button className="buy-button" type="button" disabled={blocked} onClick={() => add(true)} aria-busy={phase === "buying"}>
          {phase === "buying" ? (
            <span className="busy-label">
              <i className="spinner" aria-hidden="true" /> Opening checkout…
            </span>
          ) : (
            "Buy it now"
          )}
        </button>
        <p className="purchase-promise">{promise}</p>
        </>
      )}
      {message && (
        <p className="purchase-message" role="alert">
          {message}
        </p>
      )}
      <div className="purchase-notes">
        <p>
          <strong>{product.fulfilment === "bespoke" ? "Made to order" : "Ready to wear"}</strong>
          <span>{product.fulfilment === "bespoke" ? `Ready in ${deliveryText}` : `Delivered in ${deliveryText}`}</span>
        </p>
        <p>
          <strong>Outside Pakistan</strong>
          <a href={askAbroad} target="_blank" rel="noopener noreferrer">Order on WhatsApp</a>
        </p>
      </div>
      {added && (
        <Portal>
          <div className="cart-toast" role="status" aria-live="polite">
            <button type="button" className="cart-toast-close" onClick={() => setAdded(null)} aria-label="Dismiss">
              ×
            </button>
            <div className="cart-toast-thumb">
              <Image src={product.imageUrl ?? "/placeholder.webp"} alt={product.name} fill sizes="56px" />
            </div>
            <div className="cart-toast-body">
              <strong>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" aria-hidden="true">
                  <path d="M5 12.5l4.5 4.5L19 7.5" />
                </svg>{" "}
                Added to your bag
              </strong>
              <p>
                {product.name} — {added.variantName}
                {" · "}
                <Price amount={added.price} />
              </p>
              <p className="cart-toast-count">
                {added.inBag === 1 ? "1 of this in your bag" : `${added.inBag} of this in your bag`}
                {" · "}
                <button type="button" className="cart-toast-undo" onClick={undo}>
                  Undo
                </button>
              </p>
            </div>
            <div className="cart-toast-actions">
              <Link href="/cart" className="cart-toast-primary">
                View bag
              </Link>
              <button type="button" onClick={() => setAdded(null)}>
                Keep shopping
              </button>
            </div>
          </div>
        </Portal>
      )}
      {!product.comingSoon && !product.priceOnRequest && !allSoldOut && (
        <BuyBar
          button={addButton}
          price={(selected ?? colorVariants[0] ?? product).price}
          size={selected?.size && sizeLabel(selected.size)}
          chooses={!selected}
          disabled={blocked}
          busy={phase === "adding"}
          onAdd={() => add()}
        />
      )}
      {sizeToast && (
        <Portal>
          <div className="size-toast" role="alert">
            Please select a size first
          </div>
        </Portal>
      )}
    </div>
  );
}
