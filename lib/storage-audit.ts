import { variantKeyFor } from "./image-variants";

/** One picture the database points at: the stored file, and the smaller copies made from it. */
export type StoredPicture = { key: string | null | undefined; widths?: number[] | null };

/** Every file name the given pictures need: the original plus each smaller copy. */
export function referencedKeys(pictures: StoredPicture[]): Set<string> {
  const keys = new Set<string>();
  for (const { key, widths } of pictures) {
    if (!key) continue;
    keys.add(key);
    for (const width of widths ?? []) keys.add(variantKeyFor(key, width));
  }
  return keys;
}

/** A file younger than this is never cleaned up: an upload is stored first and written to the database a moment later (or when the form is saved). */
export const MIN_ORPHAN_AGE_MS = 48 * 3_600_000;

/** Files nothing points at any more. A file with no known age counts as new, so it is kept. */
export function findOrphans<T extends { key: string; modifiedAt?: Date }>(files: T[], referenced: Set<string>, now = Date.now()): { orphans: T[]; tooNew: T[] } {
  const loose = files.filter((file) => !referenced.has(file.key));
  const old = (file: T) => file.modifiedAt !== undefined && now - file.modifiedAt.getTime() >= MIN_ORPHAN_AGE_MS;
  return { orphans: loose.filter(old), tooNew: loose.filter((file) => !old(file)) };
}
