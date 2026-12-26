/**
 * Stock changes while a page or a sheet is open: every delivered order takes its pieces off. So a new stock number is only accepted together with the
 * number it was based on (`expectedStock`); when that is no longer the stored one, nothing is written and the owner is told the present number.
 */
export function stockChangedMessage(expected: number, current: number): string {
  return `The stock changed while you were working: it is now ${current} (it was ${expected}). Please reload and enter the new number again.`;
}

/** What one row of an uploaded stock sheet does to the stock. `was` is the number the sheet was downloaded with (older sheets do not have it). */
export function sheetStockChange(row: { stock?: number | null; wasStock?: number | null }, current: number): { set?: number; conflict?: string } {
  if (row.stock == null || row.stock === current) return {};
  if (row.wasStock == null) return { set: row.stock };
  if (row.stock === row.wasStock) return {}; // not edited: only the shop's own number moved
  if (row.wasStock !== current) return { conflict: `Stock not changed: it was ${row.wasStock} when you downloaded the sheet and is ${current} now. Download the sheet again.` };
  return { set: row.stock };
}
