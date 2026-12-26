import { expect, test } from "@playwright/test";
import { bannerTitle } from "../../lib/banner-title";
import { NEW_ARRIVAL_DAYS, newArrivalExpiry, photoLabel } from "../../lib/new-arrival";
import { relatedPieces } from "../../lib/related";
import { sizeLabel } from "../../lib/size-label";

test("the New label follows the 30 days of a new arrival; an old typed “New” is ignored and other labels stay", () => {
  const now = Date.parse("2026-12-01T00:00:00Z");
  const until = newArrivalExpiry(now);
  const day = 86_400_000;
  expect(photoLabel(null, until, now)).toBe("New");
  expect(photoLabel("New", until, now + NEW_ARRIVAL_DAYS * day - 1)).toBe("New");
  expect(photoLabel("New", until, now + NEW_ARRIVAL_DAYS * day)).toBe("");
  expect(photoLabel(" new ", null, now)).toBe("");
  expect(photoLabel("Limited", until, now)).toBe("Limited");
  expect(photoLabel(undefined, undefined, now)).toBe("");
});

test("“You may also like” is filled up to four pieces, without the piece itself and without repeats", () => {
  const list = (...slugs: string[]) => slugs.map((slug) => ({ slug }));
  const slugs = (lists: Array<Array<{ slug: string }>>) => relatedPieces(lists, "me").map((piece) => piece.slug);
  expect(slugs([list("me", "a"), list("a", "b", "me"), list("b", "c", "d", "e")])).toEqual(["a", "b", "c", "d"]);
  expect(slugs([list("a", "b", "c", "d", "e"), list("x")])).toEqual(["a", "b", "c", "d", "e"]);
  expect(relatedPieces([Array.from({ length: 15 }, (_, i) => ({ slug: `s${i}` }))], "me")).toHaveLength(10);
  expect(slugs([list("me")])).toEqual([]);
  expect(slugs([])).toEqual([]);
});

test("a banner is named after the category it opens, never “Shop now” twice", () => {
  const categories = [{ slug: "shirts", name: "Shirts" }];
  expect(bannerTitle({ ctaHref: "/collections/shirts?x=1", headline: "Shop Now" }, categories)).toBe("Shirts");
  expect(bannerTitle({ ctaHref: "https://nureasmir.com/collections/shirts", headline: "" }, categories)).toBe("Shirts");
  expect(bannerTitle({ ctaHref: "/shop", headline: "Eid collection" }, categories)).toBe("Eid collection");
  expect(bannerTitle({ ctaHref: "/collections/gone", headline: "Shop now" }, categories)).toBe("");
});

test("only the code MC is spelled out", () => {
  expect(["MC", "mc ", "M", "15.5 (SLIM)", "One size"].map(sizeLabel)).toEqual(["M Classic", "M Classic", "M", "15.5 (SLIM)", "One size"]);
});
