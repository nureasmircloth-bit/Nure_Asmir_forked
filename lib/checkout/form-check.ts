import { PHONE_EXAMPLE, toLocalMobile } from "@/lib/phone";

export type CheckoutField = "customerName" | "customerPhone" | "customerEmail" | "address" | "city" | "province" | "zone";
/** The order the fields have on the page: the first problem in this order is the one the page scrolls to. */
export const CHECKOUT_FIELDS: CheckoutField[] = ["customerName", "customerPhone", "customerEmail", "address", "city", "province", "zone"];

/** What is still missing or wrong in the checkout form, one clear sentence per field. Empty when the order can be sent. */
export function checkoutProblems(values: Partial<Record<CheckoutField, string>>): Partial<Record<CheckoutField, string>> {
  const text = (field: CheckoutField) => (values[field] ?? "").trim();
  const problems: Partial<Record<CheckoutField, string>> = {};
  if (!text("customerName")) problems.customerName = "Please enter your full name.";
  if (!text("customerPhone")) problems.customerPhone = "Please enter your mobile number, so we can confirm your order.";
  else if (!toLocalMobile(text("customerPhone"))) problems.customerPhone = `This does not look like a Pakistani mobile number. Example: ${PHONE_EXAMPLE}`;
  if (text("customerEmail") && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text("customerEmail"))) problems.customerEmail = "Please correct the e-mail address, or leave it empty.";
  if (!text("address")) problems.address = "Please enter your complete address.";
  if (!text("city")) problems.city = "Please enter your city.";
  if (!text("province")) problems.province = "Please choose your province.";
  if (!problems.city && !problems.province && !text("zone")) problems.zone = "We could not find your area by itself. Please choose the delivery area.";
  return problems;
}

/** "We have sent the details to your e-mail and WhatsApp." – only what really went out; null when nothing did. */
export function sentMessage(sent: { email?: boolean; whatsapp?: boolean } | undefined): string | null {
  const where = [sent?.email && "e-mail", sent?.whatsapp && "WhatsApp"].filter(Boolean);
  return where.length ? `We have sent the order details to your ${where.join(" and ")}.` : null;
}
