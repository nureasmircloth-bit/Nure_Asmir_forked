// Downloads ONE picture for the “add_waiting_pictures” tool, with the checks an address given by an assistant needs: only https, only a real public name (no addresses, no localhost,
// no internal names), at most three redirects (each one checked again), a time limit, a size limit that is enforced while reading, and the bytes must really be a picture.

import { validateImageUpload, sniffImageMime } from "@/lib/validation";
import { ToolInputError } from "./protocol";

/** Biggest picture taken (the admin's own limit is 10 MB; this stays below it). */
export const MAX_PICTURE_BYTES = 8 * 1024 * 1024;
const MAX_REDIRECTS = 3;
const TIMEOUT_MS = 15_000;

/** Why an address may not be fetched, or null when it may. Pure, so it can be tested without a network. */
export function addressProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "That is not a web address.";
  }
  if (url.protocol !== "https:") return "Only https addresses are accepted.";
  if (url.username || url.password) return "Addresses with a user name or password are not accepted.";
  if (url.port && url.port !== "443") return "Only the normal https port is accepted.";
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (!host.includes(".") || host.includes(":") || /^[\d.]+$/.test(host)) return "Use a picture's web address with a real name, not an IP address or a local name.";
  if (host === "localhost" || /\.(local|localhost|internal|lan|home|corp|test|invalid)$/.test(host)) return "Local and internal names are not accepted.";
  return null;
}

/** Reads the body but stops (and fails) the moment it passes the limit. */
async function readLimited(response: Response): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > MAX_PICTURE_BYTES) throw new ToolInputError(`The picture is bigger than ${MAX_PICTURE_BYTES / 1024 / 1024} MB.`);
  if (!response.body) throw new ToolInputError("The address answered with nothing.");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_PICTURE_BYTES) {
      await reader.cancel().catch(() => undefined);
      throw new ToolInputError(`The picture is bigger than ${MAX_PICTURE_BYTES / 1024 / 1024} MB.`);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, at);
    at += chunk.byteLength;
  }
  return bytes;
}

/** The picture at an address: its bytes and its real type (found from the bytes, never from what the server claims). */
export async function fetchPicture(address: string): Promise<{ bytes: Uint8Array; contentType: string }> {
  let current = address;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const problem = addressProblem(current);
    if (problem) throw new ToolInputError(problem);
    let response: Response;
    try {
      response = await fetch(current, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: "image/*", "user-agent": "NureAsmir-picture-fetch/1.0" } });
    } catch {
      throw new ToolInputError("The picture could not be downloaded (no answer in time, or the site refused).");
    }
    if (response.status >= 300 && response.status < 400) {
      const next = response.headers.get("location");
      if (!next) throw new ToolInputError("The address redirects nowhere.");
      current = new URL(next, current).toString();
      continue;
    }
    if (!response.ok) throw new ToolInputError(`The address answered with an error (${response.status}).`);
    const bytes = await readLimited(response);
    const contentType = sniffImageMime(bytes);
    if (!contentType) throw new ToolInputError("That address is not a JPG, PNG, WebP, AVIF or GIF picture.");
    const checked = validateImageUpload(contentType, bytes);
    if (!checked.ok) throw new ToolInputError(checked.error);
    return { bytes, contentType };
  }
  throw new ToolInputError("Too many redirects.");
}
