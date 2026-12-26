/** Sizes are stored as short codes. "MC" means nothing to a shopper: the size charts call that size M-Classic, so the shop does too. */
export const sizeLabel = (size: string): string => (/^mc$/i.test(size.trim()) ? "M Classic" : size);
