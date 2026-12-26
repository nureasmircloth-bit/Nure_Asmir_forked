"use client";
import { trackedFetch } from "@/lib/loader-events";
import { InternationalNotice } from "../_components/international-notice";

import Link from "next/link";
import Script from "next/script";
import { FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { clearCart, readCart, writeCart, type CartItem } from "@/lib/cart";
import { checkoutAttemptKey, clearCheckoutAttempt, syncCartWithServer } from "@/lib/cart-sync";
import { pushSupport, registerCustomerPush } from "@/lib/customer-push";
import { matchZone } from "@/lib/geo";
import { PHONE_EXAMPLE } from "@/lib/phone";
import { CHECKOUT_FIELDS, checkoutProblems, sentMessage, type CheckoutField } from "@/lib/checkout/form-check";
import { computeDeliveryCharge, freeDeliveryHint, isDeliveryMode } from "@/lib/shop-rules";
import { useLockedAction } from "@/lib/use-locked-action";
import { ThemedSelect } from "../_components/themed-select";
import { HumanCheck } from "../_components/human-check";
import { CopyButton } from "../_components/copy-button";
import { track } from "@/lib/analytics";

const GOOGLE_MERCHANT_ID = process.env.NEXT_PUBLIC_GOOGLE_MERCHANT_ID;

type Zone = { id: string; name: string; deliveryCharge: number; estimatedDaysMin: number; estimatedDaysMax: number; cities?: string[]; provinces?: string[] };
type Settings = {
  freeDeliveryThreshold: number;
  bankDepositEnabled?: boolean;
  deliveryMode?: string;
  flatDeliveryCharge?: number;
  whatsappNumber: string;
  bankName: string;
  bankAccountTitle: string;
  bankAccountNumber: string;
  bankIban: string;
  codReservationHours: number;
  bankReservationHours: number;
};
type Bank = { name: string; accountTitle: string; accountNumber: string; iban: string };
type OrderResult = {
  orderId: string;
  orderNumber: string;
  total: number;
  deliveryCharge: number;
  discount: number;
  reservationExpiresAt: string | null;
  paymentMethod: "cod" | "bank_deposit";
  whatsappNumber: string;
  bank?: Bank;
  customerEmail: string | null;
  estimatedDeliveryDate: string | null;
  sent?: { email: boolean; whatsapp: boolean };
};
/** Totals the server answered with after a price changed; they stand in for this page's own sums while the order stays the same. */
type ServerTotals = { key: string; total: number; deliveryCharge: number; discount: number };
type CouponState = { code: string; discount: number; description: string } | null;

const money = new Intl.NumberFormat("en-PK", { style: "currency", currency: "PKR", maximumFractionDigits: 0 });

const PROVINCES = [
  "Punjab",
  "Sindh",
  "Khyber Pakhtunkhwa",
  "Balochistan",
  "Islamabad Capital Territory",
  "Gilgit-Baltistan",
  "Azad Jammu and Kashmir",
];

/** Manages cart checkout, delivery selection, payment details and the resulting order. */
export default function CheckoutPage() {
  const [items, setItems] = useState<CartItem[]>([]);
  // A shopper outside Pakistan is sent to WhatsApp instead of this form (the order API refuses them as well).
  const [abroad, setAbroad] = useState(false);
  const [zones, setZones] = useState<Zone[]>([]);
  const [settings, setSettings] = useState<Settings | null>(null);
  // The delivery area is DERIVED, not stored in several places: the city and province the shopper types choose the area, an area they
  // choose by hand is used only for a place that no area covers, and until then no delivery price is shown. Whatever order things load in, the answer is the same.
  const [manualZone, setManualZone] = useState("");
  const [city, setCity] = useState("");
  const [province, setProvince] = useState("");
  const [payment, setPayment] = useState<"cod" | "bank_deposit">("cod");
  const [busy, setBusy] = useState(false);
  const submitLock = useRef(false);
  const couponLock = useRef(false);
  const receiptAction = useLockedAction();
  const pushAction = useLockedAction();
  const [pushState, setPushState] = useState<"idle" | "on" | "error">("idle");
  const [pushNote, setPushNote] = useState("");
  const [cartNotice, setCartNotice] = useState("");
  const [orderPhone, setOrderPhone] = useState("");
  const [error, setError] = useState("");
  const [result, setResult] = useState<OrderResult | null>(null);
  const [receiptMessage, setReceiptMessage] = useState("");
  const [couponInput, setCouponInput] = useState("");
  const [coupon, setCoupon] = useState<CouponState>(null);
  const [couponError, setCouponError] = useState("");
  const [couponBusy, setCouponBusy] = useState(false);

  const [customerPhone, setCustomerPhone] = useState("");
  const [problems, setProblems] = useState<Partial<Record<CheckoutField, string>>>({});
  const [serverTotals, setServerTotals] = useState<ServerTotals | null>(null);
  // The "I am human" check (off when the server sends no key). Its answer works once, so a new round starts after every attempt that used it.
  const [humanCheckKey, setHumanCheckKey] = useState("");
  const [humanToken, setHumanToken] = useState("");
  const [humanRound, setHumanRound] = useState(0);
  const formRef = useRef<HTMLFormElement>(null);

  // Browser autofill sets an input's DOM value directly without reliably firing React's onChange
  // (a known Chrome/webkit gap), so a customer whose browser autofills phone/address never updates
  // this component's state even though the field visibly shows a
  // number. Autofilled fields get a
  // detectable CSS animation (see .checkout-fields input:-webkit-autofill in globals.css); this
  // catches that and syncs state from the real DOM value the moment it fires.
  function onAutofill(setter: (value: string) => void) {
    return (event: React.AnimationEvent<HTMLInputElement>) => {
      if (event.animationName === "onAutoFillStart") setter(event.currentTarget.value);
    };
  }

  const solved = (field: CheckoutField) => setProblems((current) => (current[field] ? { ...current, [field]: undefined } : current));

  // The idempotency key (see lib/cart-sync.ts) is remembered per bag contents, so retries — double
  // clicks, flaky networks, or closing the tab mid-order and coming back — resolve to the same order
  // via findOrderByIdempotencyKey instead of creating a duplicate.

  useEffect(() => {
    const timer = window.setTimeout(() => {
      const saved = readCart();
      setItems(saved);
      // Bring a returning shopper's bag up to date (sold out / repriced) before they commit.
      void syncCartWithServer(saved).then((result) => {
        if (!result) return;
        if (result.changed) setItems(result.items);
        if (result.notice) setCartNotice(result.notice);
      });
    }, 0);
    fetch("/api/checkout/options")
      .then((response) => response.json())
      .then((data: { zones?: Zone[]; settings?: Settings | null; humanCheckKey?: string }) => {
        setZones(data.zones ?? []);
        setSettings(data.settings ?? null);
        setHumanCheckKey(data.humanCheckKey ?? "");
      })
      .catch(() => {
        setError("Delivery options could not be loaded. Please refresh and try again.");
      });
    return () => window.clearTimeout(timer);
  }, []);

  const subtotal = useMemo(() => items.reduce((sum, item) => sum + item.price * item.quantity, 0), [items]);
  const placeKnown = Boolean(city.trim() && province);
  const placeZone = useMemo(() => (placeKnown ? matchZone(zones, city, province) : null), [placeKnown, zones, city, province]);
  // An address no area covers: the shopper chooses. (Never a silent default: that used to charge Karachi's price for unknown places.)
  const mustChooseZone = placeKnown && zones.length > 0 && !placeZone;
  const zone = placeZone ?? (mustChooseZone ? zones.find((item) => item.id === manualZone) : undefined);
  const zoneId = zone?.id ?? "";
  const chargeFor = (candidate: Zone | undefined) =>
    computeDeliveryCharge({
      mode: isDeliveryMode(settings?.deliveryMode) ? settings.deliveryMode : "zones",
      subtotal,
      freeAbove: Number(settings?.freeDeliveryThreshold ?? 10000),
      zoneCharge: Number(candidate?.deliveryCharge ?? 0),
      flatCharge: Number(settings?.flatDeliveryCharge ?? 250),
    });
  // Before the city is known the charge is shown only when it is the same everywhere (free delivery, one flat price).
  const everywhere = new Set(zones.map((item) => chargeFor(item)));
  const agreedKey = JSON.stringify([items.map((item) => [item.variantId, item.quantity]), zoneId, coupon?.code ?? ""]);
  const agreed = serverTotals?.key === agreedKey ? serverTotals : null;
  const deliveryKnown = Boolean(zone) || everywhere.size === 1;
  const delivery = agreed ? agreed.deliveryCharge : zone ? chargeFor(zone) : everywhere.size === 1 ? [...everywhere][0] : 0;
  const discount = agreed ? agreed.discount : (coupon?.discount ?? 0);
  const bankOn = Boolean(settings?.bankDepositEnabled);
  const hint = freeDeliveryHint(subtotal, Number(settings?.freeDeliveryThreshold ?? 0));

  const total = agreed ? agreed.total : Math.max(0, subtotal + delivery - discount);

  async function applyCoupon(code: string, silent = false) {
    if (!code.trim() || (couponLock.current && !silent)) return;
    couponLock.current = true;
    setCouponBusy(true);
    setCouponError("");
    try {
      const response = await fetch("/api/checkout/validate-coupon", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ code, subtotal, deliveryCharge: delivery }),
      });
      const data = await response.json();
      if (!response.ok || !data.valid) {
        setCoupon(null);
        if (!silent) setCouponError(data.error ?? "This coupon isn't valid.");
        return;
      }
      setCoupon({ code: data.code, discount: data.discount, description: data.description });
    } catch {
      setCoupon(null);
      if (!silent) setCouponError("Could not check this coupon. Please try again.");
    } finally {
      couponLock.current = false;
      setCouponBusy(false);
    }
  }

  // Re-check the applied coupon whenever the cart total changes (e.g. a min-order-amount coupon
  // that was valid before a quantity change might no longer qualify).
  useEffect(() => {
    if (!coupon) return;
    // The cart total changed, so the coupon is checked again with the server (this is the point of the effect).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void applyCoupon(coupon.code, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [subtotal, delivery]);

  function removeCoupon() {
    setCoupon(null);
    setCouponInput("");
    setCouponError("");
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitLock.current) return; // a second tap in the same frame must not start a second request
    const values = Object.fromEntries(new FormData(event.currentTarget)) as Record<string, string>;
    // The form's own values, not React's state, decide what is missing: a browser that filled the fields in by itself may not have told React.
    const found = checkoutProblems({ ...values, zone: zoneId });
    setProblems(found);
    const first = CHECKOUT_FIELDS.find((field) => found[field]);
    if (first) {
      setError(found[first] ?? "");
      const input = formRef.current?.querySelector<HTMLElement>(`[data-field="${first}"] :is(input, textarea, button)`);
      input?.focus({ preventScroll: true });
      input?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    if (humanCheckKey && !humanToken) {
      setError("Please complete the “I am human” check above the button first.");
      return;
    }
    submitLock.current = true;
    setBusy(true);
    setError("");
    try {
      const response = await trackedFetch("/api/orders", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": checkoutAttemptKey(items) },
        body: JSON.stringify({
          ...values,
          zoneId,
          paymentMethod: bankOn ? payment : "cod",
          couponCode: coupon?.code,
          expectedTotal: total,
          turnstileToken: humanToken || undefined,
          items: items.map(({ variantId, quantity }) => ({ variantId, quantity })),
        }),
      });
      const data = await response.json();
      if (!response.ok) {
        setError(data.error ?? "The order could not be placed.");
        if (data.totalChanged) {
          // Show the new prices and the new total in the summary; pressing the button again agrees to them.
          const prices = new Map((data.prices as Array<{ variantId: string; price: number }>).map((entry) => [entry.variantId, entry.price]));
          const repriced = items.map((item) => ({ ...item, price: prices.get(item.variantId) ?? item.price }));
          setItems(repriced);
          writeCart(repriced);
          setServerTotals({ key: agreedKey, total: data.total, deliveryCharge: data.deliveryCharge, discount: data.discount });
        }
      } else {
        setResult(data as OrderResult);
        setOrderPhone(values.customerPhone ?? "");
        clearCheckoutAttempt();
        clearCart();
        setItems([]);
        // Fire the actual conversion event — without this, Meta/Google only ever see PageViews and
        // have no signal that a purchase happened, which makes ad-spend optimization blind.
        const trackers = window as Window & {
          fbq?: (...args: unknown[]) => void;
          gtag?: (...args: unknown[]) => void;
        };
        trackers.fbq?.("track", "Purchase", { value: data.total, currency: "PKR" });
        track("order_placed", { value: data.total, currency: "PKR" });
        trackers.gtag?.("event", "purchase", {
          transaction_id: data.orderNumber,
          value: data.total,
          currency: "PKR",
        });
      }
    } catch {
      setError("The order could not be placed. Please check your connection and try again.");
    } finally {
      submitLock.current = false;
      setBusy(false);
      if (humanCheckKey) setHumanRound((round) => round + 1); // the answer may have been used up
    }
  }

  // Google Customer Reviews opt-in — only after a successful order that actually has an email
  // (Google requires it as a field, and email is optional at checkout). Sets up the callback the platform.js script invokes once loaded via its
  // ?onload=renderOptIn query param.
  useEffect(() => {
    if (!result?.customerEmail || !GOOGLE_MERCHANT_ID) return;
    (window as Window & { renderOptIn?: () => void }).renderOptIn = () => {
      const gapiWindow = window as unknown as {
        gapi?: { load: (module: string, callback: () => void) => void; surveyoptin?: { render: (options: Record<string, unknown>) => void } };
      };
      gapiWindow.gapi?.load("surveyoptin", () => {
        gapiWindow.gapi?.surveyoptin?.render({
          merchant_id: Number(GOOGLE_MERCHANT_ID),
          order_id: result.orderNumber,
          email: result.customerEmail,
          delivery_country: "PK",
          estimated_delivery_date: result.estimatedDeliveryDate,
        });
      });
    };
  }, [result]);

  async function uploadReceipt(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!result) return;
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    form.set("orderId", result.orderId);
    await receiptAction.run(async () => {
      try {
        const response = await trackedFetch("/api/orders/payment-proof", { method: "POST", body: form });
        const data = await response.json().catch(() => ({}));
        setReceiptMessage(response.ok ? "Receipt received. We will verify it shortly." : (data as { error?: string }).error ?? "The receipt could not be uploaded.");
        if (response.ok) formElement.reset();
      } catch {
        setReceiptMessage("The receipt could not be uploaded. Please check your connection and try again.");
      }
    });
  }

  if (result) {
    return (
      <main>
        <section className="order-success">
          <p className="eyebrow">Order received</p>
          <span className="success-mark">◇</span>
          <h1>
            Thank you.
            <br />
            We have received your order.
          </h1>
          <div>
            <span>Order number</span>
            <strong>{result.orderNumber}</strong>
            <CopyButton value={result.orderNumber} label="Copy" doneMessage="Order number copied" />
          </div>
          <p>
            {sentMessage(result.sent)}{" "}
            {result.paymentMethod === "bank_deposit" ? "Please send the payment and upload the receipt below. We confirm the order as soon as it is checked." : `We will call or message you${orderPhone ? ` on ${orderPhone}` : ""} to confirm it before it is sent.`}
            {result.discount > 0 && <> Your coupon saved you {money.format(result.discount)}.</>}
          </p>
          {result.customerEmail && GOOGLE_MERCHANT_ID && (
            <Script src="https://apis.google.com/js/platform.js?onload=renderOptIn" strategy="afterInteractive" />
          )}
          {result.paymentMethod === "bank_deposit" && result.bank && (
            <aside>
              <h2>Bank deposit details</h2>
              <p>{result.bank.name}</p>
              <p>{result.bank.accountTitle}</p>
              <p>{result.bank.accountNumber}</p>
              {result.bank.iban && <p>{result.bank.iban}</p>}
              <form className="receipt-upload" onSubmit={uploadReceipt}>
                <label>
                  <span>Upload payment receipt</span>
                  <input required type="file" name="file" accept="image/jpeg,image/png,image/webp" />
                </label>
                <button disabled={receiptAction.pending} aria-busy={receiptAction.pending}>
                  {receiptAction.pending ? (
                    <span className="busy-label">
                      <span className="spinner spinner-light" aria-hidden="true" /> Uploading…
                    </span>
                  ) : (
                    "Submit receipt"
                  )}
                </button>
              </form>
              {receiptMessage && <small>{receiptMessage}</small>}
            </aside>
          )}
          {pushSupport() === "available" && pushState !== "on" && (
            <div className="push-optin">
              <button
                type="button"
                className="text-link"
                disabled={pushAction.pending}
                aria-busy={pushAction.pending}
                onClick={() =>
                  pushAction.run(async () => {
                    const outcome = await registerCustomerPush({ orderNumber: result.orderNumber, phone: orderPhone });
                    if (outcome.ok) setPushState("on");
                    else {
                      setPushState("error");
                      setPushNote(outcome.error);
                    }
                  })
                }
              >
                {pushAction.pending ? "Enabling…" : "Get order updates on this device"}
              </button>
              {pushState === "error" && <small>{pushNote}</small>}
            </div>
          )}
          {pushState === "on" && <p className="push-optin">You&apos;ll get updates here when your order is paid, shipped or delivered.</p>}
          <Link className="button button-dark" href={`/track-order?order=${encodeURIComponent(result.orderNumber)}`}>
            Track this order
          </Link>
          <p className="order-success-returns">
            Changed your mind once it arrives? <Link href="/policies/returns">Read our return policy</Link>.
          </p>
        </section>
      </main>
    );
  }

  return (
    <main>
      <section className="checkout-page">
        <header>
          <div>
            <p className="eyebrow">Secure checkout</p>
            <h1>Delivery &amp; payment</h1>
          </div>
        </header>
        {cartNotice && <p className="cart-stock-notice">{cartNotice}</p>}
        {items.length > 0 && (
          <InternationalNotice
            onAbroad={setAbroad}
            whatsappNumber={settings?.whatsappNumber}
            message={`Assalam o Alaikum. I would like to order from outside Pakistan: ${items.map((item) => `${item.name}${item.variantName ? ` (${item.variantName})` : ""} x${item.quantity}`).join(", ")}.`}
          />
        )}
        {abroad ? null : !items.length ? (
          <div className="cart-empty">
            <h2>Your bag is empty.</h2>
            <Link className="button button-dark" href="/shop">
              Return to the collection
            </Link>
          </div>
        ) : (
          <form ref={formRef} onSubmit={submit} className="checkout-layout" noValidate>
            <div className="checkout-fields">
              <fieldset>
                <legend>01 · Contact</legend>
                <div className="checkout-grid">
                  <label data-field="customerName">
                    <span>Full name *</span>
                    <input required name="customerName" autoComplete="name" aria-invalid={Boolean(problems.customerName)} onChange={() => solved("customerName")} />
                    {problems.customerName && <small className="field-problem">{problems.customerName}</small>}
                  </label>
                  <label data-field="customerPhone">
                    <span>Mobile number (WhatsApp) *</span>
                    <input
                      required
                      type="tel"
                      inputMode="tel"
                      name="customerPhone"
                      autoComplete="tel"
                      placeholder={PHONE_EXAMPLE}
                      value={customerPhone}
                      aria-invalid={Boolean(problems.customerPhone)}
                      onChange={(event) => {
                        setCustomerPhone(event.target.value);
                        solved("customerPhone");
                      }}
                      onAnimationStart={onAutofill(setCustomerPhone)}
                    />
                    {problems.customerPhone && <small className="field-problem">{problems.customerPhone}</small>}
                  </label>
                  <label className="field-wide" data-field="customerEmail">
                    <span>Email (optional)</span>
                    <input type="email" name="customerEmail" autoComplete="email" aria-invalid={Boolean(problems.customerEmail)} onChange={() => solved("customerEmail")} />
                    {problems.customerEmail && <small className="field-problem">{problems.customerEmail}</small>}
                  </label>
                  <small className="field-wide checkout-contact-hint">We call or message this number to confirm your order.</small>
                </div>
              </fieldset>
              <fieldset>
                <legend>02 · Delivery address</legend>
                <div className="checkout-grid">
                  <label className="field-wide" data-field="address">
                    <span>Complete address *</span>
                    <textarea required name="address" rows={3} autoComplete="street-address" aria-invalid={Boolean(problems.address)} onChange={() => solved("address")} />
                    {problems.address && <small className="field-problem">{problems.address}</small>}
                  </label>
                  <label data-field="city">
                    <span>City *</span>
                    <input
                      required
                      name="city"
                      autoComplete="address-level2"
                      value={city}
                      aria-invalid={Boolean(problems.city)}
                      onChange={(event) => {
                        setCity(event.target.value);
                        solved("city");
                      }}
                      onAnimationStart={onAutofill(setCity)}
                    />
                    {problems.city && <small className="field-problem">{problems.city}</small>}
                  </label>
                  <label data-field="province">
                    <span>Province *</span>
                    <ThemedSelect
                      name="province"
                      required
                      label="Province"
                      value={province}
                      onChange={(value) => {
                        setProvince(value);
                        solved("province");
                      }}
                      placeholder="Choose province"
                      options={PROVINCES.map((item) => ({ value: item, label: item }))}
                    />
                    {problems.province && <small className="field-problem">{problems.province}</small>}
                  </label>
                  {mustChooseZone ? (
                    <label className="field-wide" data-field="zone">
                      <span>Delivery area *</span>
                      <ThemedSelect
                        name="zone"
                        required
                        label="Delivery area"
                        placeholder="Choose your delivery area"
                        value={zoneId}
                        onChange={(value) => {
                          setManualZone(value);
                          solved("zone");
                        }}
                        options={zones.map((item) => {
                          const charge = chargeFor(item);
                          return { value: item.id, label: item.name, hint: `${charge ? money.format(charge) : "Free delivery"} · ${item.estimatedDaysMin}–${item.estimatedDaysMax} days` };
                        })}
                      />
                      <small>We could not find an area for “{city.trim()}”. Check the spelling, or choose the area closest to you.</small>
                      {problems.zone && <small className="field-problem">{problems.zone}</small>}
                    </label>
                  ) : (
                    <p className="field-wide checkout-area" aria-live="polite">
                      {zone ? (
                        <>
                          Delivery area: <strong>{zone.name}</strong>. {delivery ? money.format(delivery) : "Free delivery"}, {zone.estimatedDaysMin}–{zone.estimatedDaysMax} days.
                        </>
                      ) : (
                        "Enter your city and province to see the delivery charge and time."
                      )}
                    </p>
                  )}
                </div>
              </fieldset>
              <fieldset>
                <legend>03 · Payment</legend>
                <div className="payment-options">
                  <label className={payment === "cod" ? "active" : ""}>
                    <input type="radio" name="payment" checked={payment === "cod"} onChange={() => setPayment("cod")} />
                    <span>
                      <strong>Cash on delivery</strong>
                      <small>Reserved for {settings?.codReservationHours ?? 6} hours while we confirm your order.</small>
                    </span>
                  </label>
                  {bankOn && (
                    <label className={payment === "bank_deposit" ? "active" : ""}>
                      <input type="radio" name="payment" checked={payment === "bank_deposit"} onChange={() => setPayment("bank_deposit")} />
                      <span>
                        <strong>Bank deposit</strong>
                        <small>Reserved for {settings?.bankReservationHours ?? 6} hours while payment is verified.</small>
                      </span>
                    </label>
                  )}
                </div>
                {bankOn && payment === "bank_deposit" && settings?.bankAccountNumber && (
                  <aside className="bank-deposit-preview">
                    <p>Send payment to:</p>
                    <p>{settings.bankName}</p>
                    <p>{settings.bankAccountTitle}</p>
                    <p>{settings.bankAccountNumber}</p>
                    {settings.bankIban && <p>{settings.bankIban}</p>}
                    <small>You&apos;ll be asked to upload your payment receipt after placing the order.</small>
                  </aside>
                )}
              </fieldset>
              <fieldset>
                <legend>04 · Coupon (optional)</legend>
                {coupon ? (
                  <div className="checkout-grid">
                    <label className="field-wide">
                      <span>Applied</span>
                      <strong>
                        {coupon.code}
                        {coupon.description ? ` — ${coupon.description}` : ""}
                      </strong>
                    </label>
                    <button type="button" className="text-link" onClick={removeCoupon}>
                      Remove coupon
                    </button>
                  </div>
                ) : (
                  <div className="checkout-grid">
                    <label className="field-wide" htmlFor="checkout-coupon">
                      <span>Coupon code</span>
                      <input
                        id="checkout-coupon"
                        autoComplete="off"
                        value={couponInput}
                        onChange={(event) => setCouponInput(event.target.value.toUpperCase())}
                      />
                    </label>
                    <button
                      type="button"
                      className="text-link"
                      disabled={couponBusy || !couponInput.trim()}
                      onClick={() => applyCoupon(couponInput)}
                    >
                      {couponBusy ? (
                        <span className="busy-label">
                          <span className="spinner" aria-hidden="true" /> Checking…
                        </span>
                      ) : (
                        "Apply coupon"
                      )}
                    </button>
                    {couponError && <p className="checkout-error field-wide">{couponError}</p>}
                  </div>
                )}
              </fieldset>
              <label className="checkout-notes">
                <span>Order note (optional)</span>
                <textarea name="notes" rows={3} />
              </label>
            </div>
            <aside className="checkout-summary">
              <h2 className="summary-title">Your order</h2>
              {items.map((item) => (
                <div className="checkout-line" key={item.variantId}>
                  <span>
                    {item.name}
                    <small>
                      {item.variantName} · Qty {item.quantity}
                    </small>
                  </span>
                  <strong>{money.format(item.price * item.quantity)}</strong>
                </div>
              ))}
              <div className="checkout-total">
                <p>
                  <span>Subtotal</span>
                  <strong>{money.format(subtotal)}</strong>
                </p>
                <p>
                  <span>Delivery</span>
                  <strong>{!deliveryKnown ? "Choose your city" : delivery ? money.format(delivery) : "Free"}</strong>
                </p>
                {hint && <p className="free-hint"><span>{hint}</span></p>}
                {coupon && discount > 0 && (
                  <p>
                    <span>Coupon ({coupon.code})</span>
                    <strong>−{money.format(discount)}</strong>
                  </p>
                )}
                <p>
                  <span>{deliveryKnown ? "Total" : "Total before delivery"}</span>
                  <strong>{money.format(total)}</strong>
                </p>
              </div>
              {humanCheckKey && <HumanCheck siteKey={humanCheckKey} round={humanRound} onToken={setHumanToken} />}
              {error && <p className="checkout-error" role="alert">{error}</p>}
              <button className="add-button" disabled={busy}>
                {busy ? (
                  <span className="busy-label">
                    <span className="spinner spinner-light" aria-hidden="true" /> Placing order…
                  </span>
                ) : (
                  "Place order"
                )}
                <span>→︎</span>
              </button>
              <small>
                By placing the order, you agree to the store terms and reservation policy. Not the right fit?{" "}
                <Link href="/policies/returns">See our return policy</Link>.
              </small>
            </aside>
          </form>
        )}
      </section>
    </main>
  );
}
