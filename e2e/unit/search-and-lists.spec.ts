import { expect, test } from "@playwright/test";
import { SQLiteSyncDialect } from "drizzle-orm/sqlite-core";
import { gridKey, parseGridMemory } from "../../app/(store)/shop/grid-memory";
import { categoryTreeIds } from "../../lib/category-sql";
import { bandsOf } from "../../lib/price-bands";
import { buildLocalIndex, searchLocal } from "../../lib/search/local";
import { alternatives, articleBase, exactCodeMatch, looksLikeCode, normaliseCode, safeHighlight, searchableCodes } from "../../lib/search/terms";
import type { SearchDoc } from "../../lib/search/types";

const doc = (id: string, name: string, extra: Partial<SearchDoc> = {}): SearchDoc => ({
  objectID: id, name, slug: id, category: "Cat", categorySlug: "cat", type: "", color: "", sizes: [], skus: "", price: 1000, inStock: true, badge: "", description: "", imageUrl: null, blurDataUrl: null, featured: false, publishedAt: 0, ...extra,
});

test.describe("article numbers", () => {
  test("capitals, spaces and dashes do not matter", () => {
    for (const typed of ["SUT0204", "sut0204", "SUT-0204", "sut 0204", " Sut 02-04 "]) expect(normaliseCode(typed)).toBe("sut0204");
  });
  test("an article number is told apart from words", () => {
    for (const code of ["SUT0204", "for-134", "WKT 222", "SK-00026-XL", "NA-SX-OGF", "FOR-134-14.5-SLIM"]) expect(looksLikeCode(code), code).toBe(true);
    for (const words of ["shirt 15", "blue shirt", "2024 collection", "15.5", "shalwar kameez", "suit", "", "black suit 42"]) expect(looksLikeCode(words), words).toBe(false);
  });
  test("the size at the end of a size's code is dropped to get the article number", () => {
    expect(articleBase("FOR-134-14.5-SLIM", "14.5 (SLIM)")).toBe("for134");
    expect(articleBase("SUT0204-M", "M")).toBe("sut0204");
    expect(articleBase("NA-SX-OGF-175", "17.5")).toBe("nasxogf");
    expect(articleBase("WALLET1", null)).toBe("wallet1");
  });
  test("a full number opens its product; a shared or unknown one does not", () => {
    const rows = [
      { slug: "green-suit", sku: "SUT0204-S", size: "S" },
      { slug: "green-suit", sku: "SUT0204-M", size: "M" },
      { slug: "other-suit", sku: "SUT02041-M", size: "M" },
      { slug: "twin-a", sku: "WKT-222-S", size: "S" },
      { slug: "twin-b", sku: "WKT222-M", size: "M" },
    ];
    expect(exactCodeMatch("sut 0204", rows)).toBe("green-suit");
    expect(exactCodeMatch("SUT-0204-m", rows)).toBe("green-suit");
    expect(exactCodeMatch("SUT02", rows)).toBeNull();
    expect(exactCodeMatch("WKT222", rows)).toBeNull();
  });
  test("the built-in search finds a number typed with other dashes, and never a neighbour's", () => {
    const index = buildLocalIndex([doc("1", "Green Suit", { skus: searchableCodes([{ sku: "SUT-0204-M", size: "M" }]) }), doc("2", "Blue Suit", { skus: searchableCodes([{ sku: "SUT-0205-M", size: "M" }]) })]);
    for (const typed of ["SUT0204", "sut 0204", "SUT-0204", "sut0204m"]) expect(searchLocal(index, typed, 5).hits.map((hit) => hit.objectID), typed).toEqual(["1"]);
  });
});

test.describe("local spellings", () => {
  const index = buildLocalIndex([doc("k", "White Shalwar Kameez"), doc("w", "Black Waistcoat"), doc("s", "Gold Sherwani"), doc("u", "Cream Kurta Pajama")]);
  const found = (query: string) => searchLocal(index, query, 9).hits.map((hit) => hit.objectID);
  test("kamiz, waskat and shadi find what they mean", () => {
    expect(found("shalwar kamiz")).toEqual(["k"]);
    expect(found("salwar qameez")).toEqual(["k"]);
    expect(found("waskat")).toEqual(["w"]);
    expect(found("wasket")).toEqual(["w"]);
    expect(found("shadi")).toContain("s");
    expect(found("wedding")).toContain("s");
  });
  test("kurta shows kurtas, not shalwar kameez first", () => expect(found("kurta")).toEqual(["u"]));
  test("the database search looks for the same spellings", () => {
    expect(alternatives("Waskat")).toContain("waistcoat");
    expect(alternatives("shadi")).toEqual(["shadi", "sherwani"]);
    expect(alternatives("sherwani")).not.toContain("wedding");
    expect(alternatives("blue")).toEqual(["blue"]);
  });
});

test("an & in a highlighted name is shown once, and a name can not inject markup", () => {
  const index = buildLocalIndex([doc("1", "Black & White <b>Shirt</b>")]);
  const { highlight } = searchLocal(index, "white", 5).hits[0];
  expect(safeHighlight(highlight ?? "")).toBe("Black &amp; <mark>White</mark> &lt;b&gt;Shirt&lt;/b&gt;");
});

test("the filters panel and the product list use the same category tree", () => {
  const query = new SQLiteSyncDialect().sqlToQuery(categoryTreeIds("shirts"));
  expect(query.sql).toContain("with recursive tree");
  expect(query.params).toEqual(["shirts"]);
});

test("price buttons follow the products that are there", () => {
  expect(bandsOf([14_500, 78_000])).toEqual({ low: false, mid: false, high: true });
  expect(bandsOf([5000])).toEqual({ low: true, mid: true, high: false });
  expect(bandsOf([])).toEqual({ low: false, mid: false, high: false });
});

test.describe("coming back to a product list", () => {
  const now = 1_000_000_000;
  const memory = { at: now, items: [{ id: "1" }], count: 60, page: 2, category: "all", sort: "newest", filters: { sizes: ["M"], colors: [], inStock: true, max: 5000 }, query: "", slug: "green-suit", top: 120 };
  test("a fresh entry is returned whole", () => {
    expect(parseGridMemory(JSON.stringify(memory), now + 1000)).toMatchObject({ page: 2, slug: "green-suit", filters: { sizes: ["M"], inStock: true, max: 5000 } });
    expect(gridKey("/collections/shirts", "?sizes=M")).toBe("na-grid:/collections/shirts?sizes=M");
  });
  test("an old, empty or damaged entry is ignored", () => {
    expect(parseGridMemory(JSON.stringify(memory), now + 31 * 60_000)).toBeNull();
    expect(parseGridMemory(JSON.stringify({ ...memory, items: [] }), now)).toBeNull();
    expect(parseGridMemory(JSON.stringify({ ...memory, filters: null }), now)).toBeNull();
    expect(parseGridMemory("{", now)).toBeNull();
    expect(parseGridMemory(null, now)).toBeNull();
  });
});
