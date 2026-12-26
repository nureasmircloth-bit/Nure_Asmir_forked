/**
 * Structured data for search engines, ready to be placed inside a <script> element. Every "<" is written as \u003c (the same character to a
 * JSON reader), so words typed in the admin such as "</script>" can never end the element early and run as code on the page.
 */
export function jsonLdHtml(data: unknown): { __html: string } {
  return { __html: JSON.stringify(data).replace(/</g, "\\u003c") };
}
