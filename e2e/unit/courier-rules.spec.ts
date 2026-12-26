import { expect, test } from "@playwright/test";
import { pickDefaultSize } from "../../lib/default-size";
import { CANCEL_AT_TCS, courierStage, customerFacingCourierStatus, isPublicHistory, publicHistoryNote } from "../../lib/order-rules";
import { ORDER_SHEET_COLUMNS, parseOrderTable } from "../../lib/order-sheet";
import { parseUpdateTable } from "../../lib/product-sheet";
import { sheetStockChange } from "../../lib/stock-edit";

test.describe("what a TCS status means", () => {
  const cases: Array<[string, string[]]> = [
    ["delivered", ["Delivered", "DELIVERED", "Shipment Delivered", " shipment delivered. ", "Delivered to Consignee", "OK - Delivered"]],
    ["failed_attempt", ["Delivery Unsuccessful", "Could not be delivered", "Not Delivered", "Shipment not delivered", "Undelivered", "Unable to deliver", "Delivery Failed", "Unsuccessful delivery attempt", "Consignee Refused"]],
    ["handed_over", ["Arrived at Delivery Facility", "Shipment Picked Up", "Collected from shipper", "In transit", "Departed from Lahore"]],
    ["booked", ["Not picked up", "Pickup failed", "Awaiting pickup", "To be collected", "Pickup Cancelled", "Shipment Booked"]],
    ["returned", ["Return to Shipper", "RTO", "Returned to Origin"]],
  ];
  for (const [stage, texts] of cases) for (const text of texts) test(`"${text}" is ${stage}`, () => expect(courierStage(text)).toBe(stage));
  test("texts we do not know mean nothing", () => {
    for (const text of ["Scheduled for delivery", "Delivery rescheduled", "Delivered to neighbour?", "Partially delivered", "On hold", "Shipment cancelled", "Delivery", "Delivered to wrong address"]) expect(courierStage(text), text).toBeNull();
  });
  test("the owner's own reminder is not shown to the customer as it is", () => expect(customerFacingCourierStatus(CANCEL_AT_TCS)).toBe("Cancelled"));
});

test.describe("what the customer sees of an order's history", () => {
  const admin = "owner@example.com";
  test("notes typed by an admin stay private; only the listed reason is shown", () => {
    expect(publicHistoryNote({ status: "cancelled", note: "Item is out of stock — sold it to my cousin", actorEmail: admin })).toBe("Item is out of stock");
    expect(publicHistoryNote({ status: "cancelled", note: "Another reason — rude customer", actorEmail: admin })).toBeNull();
    expect(publicHistoryNote({ status: "confirmed", note: "called twice, sounds fishy", actorEmail: admin })).toBeNull();
  });
  test("the customer's own words and the shop's automatic lines are shown", () => {
    expect(publicHistoryNote({ status: "cancelled", note: "I changed my mind — sorry", actorEmail: "customer" })).toBe("I changed my mind — sorry");
    expect(publicHistoryNote({ status: "delivered", note: "TCS: Delivered", actorEmail: "system" })).toBe("TCS: Delivered");
    expect(publicHistoryNote({ status: "delivered", note: null, actorEmail: "system" })).toBeNull();
  });
  test("remarks about the parcel booking are no steps", () => {
    expect(isPublicHistory({ fromStatus: null, status: "pending_confirmation" })).toBe(true);
    expect(isPublicHistory({ fromStatus: null, status: "confirmed" })).toBe(true); // placed by the owner
    expect(isPublicHistory({ fromStatus: "confirmed", status: "cancelled" })).toBe(true);
    expect(isPublicHistory({ fromStatus: null, status: "cancelled" })).toBe(false); // "TCS did NOT confirm cancelling…" of older orders
    expect(isPublicHistory({ fromStatus: "confirmed", status: "confirmed" })).toBe(false);
  });
});

test.describe("the bulk order sheet", () => {
  const header = ORDER_SHEET_COLUMNS.map((column) => column.label);
  const row = (group: string | number, name: string, sku: string, quantity: string | number = 1) => {
    const values: Record<string, unknown> = { group, name, phone: name ? `0300${String([...name].reduce((sum, letter) => sum + letter.charCodeAt(0), 1000000))}` : "", city: name && "Lahore", province: name && "Punjab", address: name && "Street 1", zone: name && "Lahore", paymentMethod: name && "cod", sku, quantity };
    return ORDER_SHEET_COLUMNS.map((column) => values[column.key] ?? "");
  };
  const read = (...rows: unknown[][]) => {
    const parsed = parseOrderTable([header, ...rows]);
    return { orders: parsed.orders.map((order) => `${order.customerName}: ${order.items.map((item) => `${item.sku}x${item.quantity}`).join(" ")}`), problems: parsed.problems };
  };
  test("rows without a name belong to the customer above, the same number is the same order", () => {
    expect(read(row("", "Ali", "A"), row("", "", "B", 2), row(7, "Bilal", "C"), row("", "Danish", "D"), row(7, "", "E"))).toEqual({ orders: ["Ali: Ax1 Bx2", "Bilal: Cx1 Ex1", "Danish: Dx1"], problems: [] });
  });
  test("after a bad first row the next rows never go to the customer above: the whole order is left out", () => {
    const result = read(row("", "Ali", "A"), row("", "Bilal", ""), row("", "", "B"), row("", "Danish", "D"));
    expect(result.orders).toEqual(["Ali: Ax1", "Danish: Dx1"]);
    expect(result.problems).toEqual([{ row: 3, message: "Missing Product SKU. The whole order of Bilal is left out." }]);
  });
  test("a bad later row leaves out its own order only, also when it comes back by number", () => {
    const result = read(row(1, "Ali", "A"), row(1, "Ali", "B", "two"), row(2, "Bilal", "C"), row(1, "Ali", "D"));
    expect(result.orders).toEqual(["Bilal: Cx1"]);
    expect(result.problems.map((problem) => problem.row)).toEqual([3]);
  });
  test("two customers under one number: that order is left out, and rows below it too", () => {
    const result = read(row(1, "Ali", "A"), row(2, "Bilal", "B"), row(1, "Danish", "C"), row("", "", "D"));
    expect(result.orders).toEqual(["Bilal: Bx1"]);
    expect(result.problems).toHaveLength(1);
  });
  test("the template's example rows are ignored silently, and never mix with real rows", () => {
    const examples = [row(1, "Example: Ayesha Khan", "EXAMPLE-1"), row(2, "Example: Bilal Ahmed", "EXAMPLE-1"), row(2, "Example: Bilal Ahmed", "EXAMPLE-2", 2)];
    expect(read(...examples)).toEqual({ orders: [], problems: [] });
    expect(read(...examples, row(1, "Ali", "A"), row(1, "", "B"))).toEqual({ orders: ["Ali: Ax1 Bx1"], problems: [] });
  });
  test("a customer typed over an example without changing the code is reported", () => {
    const result = read(row(1, "Ali", "EXAMPLE-1"));
    expect(result.orders).toEqual([]);
    expect(result.problems[0].message).toContain("type the real product code");
  });
});

test.describe("stock numbers typed while orders come in", () => {
  test("only an edited number is written, and only on the number it was based on", () => {
    expect(sheetStockChange({ stock: 12, wasStock: 10 }, 10)).toEqual({ set: 12 });
    expect(sheetStockChange({ stock: 10, wasStock: 10 }, 7)).toEqual({}); // three were delivered meanwhile: 7 stays 7
    expect(sheetStockChange({ stock: 12, wasStock: 10 }, 7).conflict).toContain("is 7 now");
    expect(sheetStockChange({ stock: 7, wasStock: 10 }, 7)).toEqual({});
    expect(sheetStockChange({ stock: null, wasStock: 10 }, 7)).toEqual({});
    expect(sheetStockChange({ stock: 0, wasStock: 10 }, 10)).toEqual({ set: 0 });
    expect(sheetStockChange({ stock: 12 }, 7)).toEqual({ set: 12 }); // a sheet downloaded before this column existed
  });
  test("the downloaded number is read from the sheet", () => {
    const { rows } = parseUpdateTable([["Product code (do not change)", "In stock", "Stock when downloaded (do not change)"], ["A-1", 5, 9], ["A-2", 5, ""]]);
    expect(rows[0]).toMatchObject({ sku: "A-1", stock: 5, wasStock: 9 });
    expect(rows[1].wasStock).toBeUndefined();
  });
});

test("the default size is always an active one", () => {
  const size = (id: string, over = {}) => ({ id, isDefault: false, status: "active", available: 1, ...over });
  expect(pickDefaultSize([size("s"), size("m", { isDefault: true })])).toBe("m");
  expect(pickDefaultSize([size("s", { isDefault: true, status: "archived" }), size("m", { available: 0 }), size("l")])).toBe("l");
  expect(pickDefaultSize([size("s", { status: "archived" }), size("m", { available: 0 })])).toBe("m");
  expect(pickDefaultSize([size("s", { status: "archived" })])).toBeNull();
  expect(pickDefaultSize([])).toBeNull();
});
