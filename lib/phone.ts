/** Pakistani mobile numbers, however people type them. Pure: used by the checkout page and by the server, so both agree on what is valid. */

/** What the shopper sees as an example and in messages. */
export const PHONE_EXAMPLE = "0300 1234567";

/** "0300 123-4567", "+92 300 1234567", "0092 300…", "+92 (0)300…" and "300 1234567" → "03001234567". Null when it is not a Pakistani mobile number. */
export function toLocalMobile(raw: string | null | undefined): string | null {
  let digits = String(raw ?? "").replace(/\D/g, "");
  if (digits.startsWith("0092")) digits = digits.slice(4);
  else if (digits.startsWith("92") && digits.length > 10) digits = digits.slice(2);
  digits = digits.replace(/^0/, ""); // the 0 of "0300", also when typed after the country code
  return /^3\d{9}$/.test(digits) ? `0${digits}` : null;
}

/** The way a number is saved on an order: "+923001234567". Null when it is not a Pakistani mobile number. */
export function toStoredMobile(raw: string | null | undefined): string | null {
  const local = toLocalMobile(raw);
  return local ? `+92${local.slice(1)}` : null;
}
