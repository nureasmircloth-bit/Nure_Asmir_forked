import { expect, test } from "@playwright/test";
import { checkArguments } from "../../lib/mcp/protocol";
import { addressProblem } from "../../lib/mcp/fetch-picture";
import { ADD_PICTURES_INPUT } from "../../lib/mcp/product-tool-schemas";
import { parseScopes, SCOPES } from "../../lib/mcp/token";

test.describe("AI pictures: where a picture may be downloaded from", () => {
  test("a normal https address with a real name is accepted", () => {
    expect(addressProblem("https://example.com/photos/white-1.jpg")).toBeNull();
    expect(addressProblem("https://cdn.shop.example.co.uk/a.webp?x=1")).toBeNull();
  });

  test("anything that could reach inside a network is refused", () => {
    for (const bad of [
      "http://example.com/a.jpg",
      "https://127.0.0.1/a.jpg",
      "https://10.0.0.5/a.jpg",
      "https://[::1]/a.jpg",
      "https://localhost/a.jpg",
      "https://intranet/a.jpg",
      "https://printer.local/a.jpg",
      "https://metadata.internal/a.jpg",
      "https://user:pass@example.com/a.jpg",
      "https://example.com:8443/a.jpg",
      "ftp://example.com/a.jpg",
      "not a url",
    ]) {
      expect(addressProblem(bad), bad).not.toBeNull();
    }
  });
});

const SCHEMA = ADD_PICTURES_INPUT as unknown as Record<string, unknown>;

test.describe("AI pictures: the tool's arguments and permission", () => {
  const good = { product: "Plaid Check Shirt", pictures: [{ fileName: "plaid-1.jpg", url: "https://example.com/plaid-1.jpg" }] };

  test("a proper call passes, and the limits hold (at most 8 pictures, nothing extra; an empty list is refused by the tool itself)", () => {
    expect(checkArguments(SCHEMA, good)).toBeNull();
    const nine = Array.from({ length: 9 }, (_, i) => ({ fileName: `p${i}.jpg`, url: "https://example.com/p.jpg" }));
    expect(checkArguments(SCHEMA, { ...good, pictures: nine })).not.toBeNull();
    expect(checkArguments(SCHEMA, { ...good, extra: 1 })).not.toBeNull();
    expect(checkArguments(SCHEMA, { product: "X" })).not.toBeNull();
  });

  test("pictures are their own permission, so tokens made before it was added cannot add pictures", () => {
    expect(Object.keys(SCOPES)).toContain("products:pictures");
    expect(parseScopes("catalog:read, products:write")).not.toContain("products:pictures");
    expect(parseScopes("products:pictures")).toEqual(["products:pictures"]);
  });
});
