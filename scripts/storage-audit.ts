// Audit: list everything in the Neon public media bucket, compare against every key referenced in the
// database (originals + generated variants), and report/delete anything orphaned.
// Usage: node --env-file=.env.local ./node_modules/tsx/dist/cli.mjs scripts/storage-audit.ts [--delete]
//
// IMPORTANT: whenever a new image-bearing table or column is added anywhere in the app (a new
// media field on a model, a new content type entirely), it MUST be added to the `pictures` list
// built below. This script previously missed the `categories` table and campaign slides' mobile
// image fields entirely, which meant a real --delete run wiped currently-in-use category cover
// photos and a campaign slide's mobile crop, believing them orphaned. Ran once without --delete
// first is the only way to catch a gap like that before it deletes anything.
//
// This script audits the PUBLIC media bucket (product / category / campaign images) only. Payment proofs
// live in the separate private bucket and are never listed or deleted here.

import { S3Client, ListObjectsV2Command, DeleteObjectCommand } from "@aws-sdk/client-s3";
import { db, schema } from "../db";
import { findOrphans, referencedKeys } from "../lib/storage-audit";

// Prefixes in the media bucket that are not tracked in the database (none today).
const NON_IMAGE_PREFIXES: string[] = [];

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
}

const client = new S3Client({
  region: process.env.AWS_REGION || "ap-southeast-1",
  endpoint: requireEnv("AWS_ENDPOINT_URL_S3"),
  credentials: {
    accessKeyId: requireEnv("AWS_ACCESS_KEY_ID"),
    secretAccessKey: requireEnv("AWS_SECRET_ACCESS_KEY"),
  },
  forcePathStyle: true,
});
const bucket = process.env.STORAGE_PUBLIC_BUCKET || "nure-asmir-media";

async function listAllKeys(): Promise<{ key: string; size: number; modifiedAt?: Date }[]> {
  const keys: { key: string; size: number; modifiedAt?: Date }[] = [];
  let token: string | undefined;
  do {
    const result = await client.send(
      new ListObjectsV2Command({ Bucket: bucket, ContinuationToken: token }),
    );
    for (const obj of result.Contents ?? []) {
      if (obj.Key) keys.push({ key: obj.Key, size: obj.Size ?? 0, modifiedAt: obj.LastModified });
    }
    token = result.NextContinuationToken;
  } while (token);
  return keys;
}

async function main() {
  const shouldDelete = process.argv.includes("--delete");

  const [images, slides, categories, sitePictures] = await Promise.all([
    db.select({ r2Key: schema.productImages.r2Key, variantWidths: schema.productImages.variantWidths }).from(schema.productImages),
    db
      .select({
        r2Key: schema.campaignSlides.r2Key,
        variantWidths: schema.campaignSlides.variantWidths,
        mobileR2Key: schema.campaignSlides.mobileR2Key,
        mobileVariantWidths: schema.campaignSlides.mobileVariantWidths,
      })
      .from(schema.campaignSlides),
    db
      .select({
        imageR2Key: schema.categories.imageR2Key,
        imageVariantWidths: schema.categories.imageVariantWidths,
        heroR2Key: schema.categories.heroR2Key,
        heroVariantWidths: schema.categories.heroVariantWidths,
        sizeChartR2Key: schema.categories.sizeChartR2Key,
      })
      .from(schema.categories),
    db.select({ r2Key: schema.siteImages.r2Key, variantWidths: schema.siteImages.variantWidths }).from(schema.siteImages),
  ]);

  // Some rows carry more than one picture (a banner has a phone crop, a category has a wide photo and a size chart): each one is listed on its own.
  const referenced = referencedKeys([
    ...images.map((row) => ({ key: row.r2Key, widths: row.variantWidths })),
    ...slides.flatMap((row) => [
      { key: row.r2Key, widths: row.variantWidths },
      { key: row.mobileR2Key, widths: row.mobileVariantWidths },
    ]),
    ...categories.flatMap((row) => [
      { key: row.imageR2Key, widths: row.imageVariantWidths },
      { key: row.heroR2Key, widths: row.heroVariantWidths },
      { key: row.sizeChartR2Key },
    ]),
    ...sitePictures.map((row) => ({ key: row.r2Key, widths: row.variantWidths })),
  ]);

  const allObjects = await listAllKeys();
  const excluded = allObjects.filter((obj) => NON_IMAGE_PREFIXES.some((prefix) => obj.key.startsWith(prefix)));
  const actual = allObjects.filter((obj) => !NON_IMAGE_PREFIXES.some((prefix) => obj.key.startsWith(prefix)));
  if (excluded.length) {
    console.log(`Skipping ${excluded.length} non-image objects under: ${NON_IMAGE_PREFIXES.join(", ")}`);
  }

  const { orphans, tooNew } = findOrphans(actual, referenced);
  const totalOrphanBytes = orphans.reduce((sum, o) => sum + o.size, 0);

  console.log(`Total objects in the media bucket: ${actual.length}`);
  console.log(`Referenced in DB (incl. variants): ${referenced.size}`);
  console.log(`Orphaned objects: ${orphans.length} (${(totalOrphanBytes / 1024).toFixed(1)} KB)`);
  for (const o of orphans) console.log(`  - ${o.key} (${o.size} bytes)`);
  if (tooNew.length) console.log(`Not referenced yet, but uploaded in the last 48 hours, so left alone: ${tooNew.length}`);

  if (shouldDelete && orphans.length) {
    // A referenced-set built from an incomplete table list (see the note at the top of this file)
    // looks, from here, indistinguishable from a genuinely messy bucket — both report "lots of
    // orphans". A real cleanup after normal usage is rarely more than a handful of leftover
    // objects; a run that wants to delete a large slice of the whole bucket is far more likely a
    // missed table than an actual mess, so it refuses to run unattended and asks for a second flag.
    const orphanShare = orphans.length / actual.length;
    if (actual.length > 5 && orphanShare > 0.3 && !process.argv.includes("--confirm-mass-delete")) {
      console.log(
        `\nRefusing to delete: ${orphans.length}/${actual.length} objects (${(orphanShare * 100).toFixed(0)}%) would be removed.`,
      );
      console.log("That's unusually high for normal cleanup — re-check the pictures listed above covers every image-bearing table.");
      console.log("If this is genuinely expected, re-run with --delete --confirm-mass-delete.");
      process.exit(1);
    }
    console.log(`\nDeleting ${orphans.length} orphaned objects...`);
    for (const o of orphans) {
      await client.send(new DeleteObjectCommand({ Bucket: bucket, Key: o.key }));
      console.log(`  deleted ${o.key}`);
    }
  }

  process.exit(0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
