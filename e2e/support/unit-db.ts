import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { applyMigrations } from "../../scripts/local-db.mjs";

const file = path.join(os.tmpdir(), `nure-asmir-unit-${process.pid}.sqlite`);

/**
 * A fresh, empty database file (made from the real migrations) for unit tests of code that reads and writes it. Nothing can leave the
 * computer: every mail, message and push credential is blanked. Call `startUnitDb()` in beforeAll and the returned `stop` in afterAll.
 */
export function startUnitDb(): { raw: InstanceType<typeof Database>; stop: () => void } {
  if (!fs.existsSync(file)) applyMigrations(file, { reset: true });
  for (const key of Object.keys(process.env)) if (/RESEND|BREVO|WHATSAPP|FIREBASE|TURNSTILE|TCS_|GROQ|ALGOLIA|TELEGRAM|D1_HTTP/.test(key)) delete process.env[key];
  const before = process.env.LOCAL_DB_PATH;
  process.env.LOCAL_DB_PATH = file;
  // Background work asks for the Worker's context: give it an empty one instead of letting it start a Worker emulator.
  (globalThis as Record<symbol, unknown>)[Symbol.for("__cloudflare-context__")] = { env: {}, ctx: { waitUntil: () => undefined }, cf: {} };
  const raw = new Database(file);
  raw.pragma("busy_timeout = 5000");
  raw.pragma("foreign_keys = ON");
  return {
    raw,
    stop: () => {
      raw.close();
      if (before === undefined) delete process.env.LOCAL_DB_PATH;
      else process.env.LOCAL_DB_PATH = before;
    },
  };
}
