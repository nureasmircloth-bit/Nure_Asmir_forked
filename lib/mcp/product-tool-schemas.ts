// What the product tools accept. Pure (no database), so a unit test can check the real schemas: a missing limit here is a bug the test must catch.

import { ROWS_SCHEMA } from "@/lib/import/sheet-rows";
import { SHEET_COLUMNS } from "@/lib/product-sheet";

/** What one row looks like, written for the assistant. */
export const ROW_HELP =
  "One object for each COLOUR of a product (or for each size; both work and can be mixed), written like the owner's Excel sheet. Keys: " +
  SHEET_COLUMNS.map((column) => `${column.key}${column.required ? "*" : ""}`).join(", ") +
  ". Examples: sizes as one text with commas (\"14.5, 15.5, 16.5\") or a list; price, oldPrice and stock as ONE number for every size or one for each size in the same order (\"5800, 5800, 6200\"); " +
  "leave price empty (or \"On request\") when the owner tells the price on WhatsApp: the shop then shows Price on request, and the preview lists those products; " +
  "code is the owner's own article number (each size then gets its own code made from it); photos are the picture FILE NAMES the owner will drop later (\"white-1.jpg, white-2.jpg\"); " +
  "show is Yes/No. Another colour of the same product is another row with the same name and a different colour.";

/** The rows argument, with its limit. */
export const ROWS_PROPERTY = { ...ROWS_SCHEMA, description: ROW_HELP };

/** The arguments of prepare_products. */
export const PREPARE_INPUT = { type: "object", properties: { rows: ROWS_PROPERTY }, required: ["rows"], additionalProperties: false } as const;

/** The arguments of create_products: the same rows, and the confirmation prepare_products gave. */
export const CREATE_INPUT = {
  type: "object",
  properties: { rows: ROWS_PROPERTY, confirm: { type: "string", description: "The confirmation prepare_products gave for these exact rows (it is used up by one create_products call)." } },
  required: ["rows", "confirm"],
  additionalProperties: false,
} as const;

/** The arguments of products_waiting_for_pictures. */
export const WAITING_INPUT = {
  type: "object",
  properties: { page: { type: "integer", minimum: 1, maximum: 1000, description: "Which page of products (20 on a page). Default 1. The answer says when there is a next page." } },
  additionalProperties: false,
} as const;

/** Pictures for one product that waits for them: each is a waiting file name and the address to download it from. */
export const ADD_PICTURES_INPUT = {
  type: "object",
  properties: {
    product: { type: "string", minLength: 1, maxLength: 200, description: "The product's name or its web address name (slug), as products_waiting_for_pictures shows it." },
    pictures: {
      type: "array",
      minItems: 1,
      maxItems: 8,
      description: "Up to 8 pictures per call. Each one answers a file name that products_waiting_for_pictures lists for this product.",
      items: {
        type: "object",
        properties: {
          fileName: { type: "string", minLength: 1, maxLength: 200, description: "One of the waiting file names for this product, exactly as listed." },
          url: { type: "string", minLength: 8, maxLength: 2000, description: "https address of the picture (JPG, PNG, WebP, AVIF or GIF, at most 8 MB)." },
        },
        required: ["fileName", "url"],
        additionalProperties: false,
      },
    },
  },
  required: ["product", "pictures"],
  additionalProperties: false,
} as const;
