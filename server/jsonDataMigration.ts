// One-time import of the data that used to live only in the server's JSON files
// (data/catalog.json and data/preserved_images.json) into Firestore.
//
// Before this existed, production read some data from those files at request time:
//   - GET /api/catalog let groupColor, groupVariation and bundleItems from catalog.json
//     override what Firestore held, and used catalog.json when Firestore was empty.
//   - Saved catalog images were looked up in preserved_images.json when Firestore had
//     no preserved_images doc for that design.
// On Vercel those files are re-copied on every cold start and anything written to them
// is lost, so the server now reads and writes Firestore only. This import bakes the file
// values into Firestore once, so what users see does not change.
//
// It is additive and safe to run more than once: it only fills in what Firestore lacks
// (or what the file overrode before), and a marker doc stops it from running again.

import type * as admin from "firebase-admin";

export const MIGRATION_COLLECTION = "app_meta";
export const MIGRATION_DOC_ID = "json_data_migration";
export const MIGRATION_VERSION = 1;

// Firestore rejects docs over 1 MiB; stay well under it.
const MAX_INLINE_IMAGE_BYTES = 900 * 1024;
const BATCH_LIMIT = 400;

export interface BundledCatalogItem {
  id: string;
  groupColor?: boolean;
  groupVariation?: boolean;
  bundleItems?: { catalogId: string; qty: number }[];
  rarity?: string;
  [key: string]: unknown;
}

export interface PreservedImageSet {
  customImage?: string;
  customImageSleeve?: string;
  customImageBox?: string;
}

export interface JsonMigrationInput {
  // Loaded only when the import still needs to run (preserved_images.json is ~17 MB).
  loadBundledCatalog: () => BundledCatalogItem[];
  loadBundledPreservedImages: () => Record<string, PreservedImageSet>;
  /** Turns a data: URL into a hosted URL (Firebase Storage). Returns other values as is. */
  uploadImage: (value: string, folder: string) => Promise<string | undefined>;
  log?: (msg: string) => void;
}

export interface JsonMigrationResult {
  skipped: boolean;
  catalogSeeded: number;
  catalogUpdated: number;
  imagesCopied: number;
  imagesSkipped: string[];
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): Partial<T> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (v !== undefined) out[k] = v;
  }
  return out as Partial<T>;
}

/**
 * The fields GET /api/catalog used to take from catalog.json instead of Firestore.
 * Returns the changes needed so Firestore alone gives the same result.
 */
export function catalogOverridePatch(
  firestoreItem: Record<string, any>,
  fileItem: BundledCatalogItem
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (fileItem.groupColor !== undefined && fileItem.groupColor !== firestoreItem.groupColor) {
    patch.groupColor = fileItem.groupColor;
  }
  if (fileItem.groupVariation !== undefined && fileItem.groupVariation !== firestoreItem.groupVariation) {
    patch.groupVariation = fileItem.groupVariation;
  }
  if (
    Array.isArray(fileItem.bundleItems) &&
    fileItem.bundleItems.length > 0 &&
    JSON.stringify(fileItem.bundleItems) !== JSON.stringify(firestoreItem.bundleItems)
  ) {
    patch.bundleItems = fileItem.bundleItems;
  }
  if (!firestoreItem.rarity && fileItem.rarity) {
    patch.rarity = fileItem.rarity;
  }
  return patch;
}

export async function migrateJsonDataToFirestore(
  db: admin.firestore.Firestore,
  input: JsonMigrationInput
): Promise<JsonMigrationResult> {
  const log = input.log ?? (() => {});
  const result: JsonMigrationResult = {
    skipped: false,
    catalogSeeded: 0,
    catalogUpdated: 0,
    imagesCopied: 0,
    imagesSkipped: [],
  };

  const markerRef = db.collection(MIGRATION_COLLECTION).doc(MIGRATION_DOC_ID);
  const marker = await markerRef.get();
  if (marker.exists && (marker.data()?.version ?? 0) >= MIGRATION_VERSION) {
    return { ...result, skipped: true };
  }

  const bundledCatalog = input.loadBundledCatalog();
  const bundledPreservedImages = input.loadBundledPreservedImages();

  // 1. Catalog
  const catalogRef = db.collection("catalog");
  const catalogSnap = await catalogRef.get();
  const writes: Array<{ id: string; data: Record<string, unknown> }> = [];

  if (catalogSnap.empty) {
    // Production showed catalog.json whenever Firestore had no catalog docs.
    for (const item of bundledCatalog) {
      if (!item?.id) continue;
      const { id, ...data } = item;
      writes.push({ id, data: stripUndefined(data) });
    }
    result.catalogSeeded = writes.length;
  } else {
    const fileById = new Map(bundledCatalog.filter(i => i?.id).map(i => [i.id, i]));
    catalogSnap.forEach(doc => {
      const fileItem = fileById.get(doc.id);
      if (!fileItem) return;
      const patch = catalogOverridePatch(doc.data(), fileItem);
      if (Object.keys(patch).length > 0) writes.push({ id: doc.id, data: patch });
    });
    result.catalogUpdated = writes.length;
  }

  for (let i = 0; i < writes.length; i += BATCH_LIMIT) {
    const batch = db.batch();
    for (const w of writes.slice(i, i + BATCH_LIMIT)) {
      batch.set(catalogRef.doc(w.id), w.data, { merge: true });
    }
    await batch.commit();
  }
  log(`JSON migration: catalog seeded ${result.catalogSeeded}, updated ${result.catalogUpdated}`);

  // 2. Preserved catalog images. Production used the file entry only when Firestore had
  // no doc for that design, so copy just those.
  const imagesRef = db.collection("preserved_images");
  const existingImages = await imagesRef.select().get();
  const existingIds = new Set(existingImages.docs.map(d => d.id));

  for (const [id, images] of Object.entries(bundledPreservedImages)) {
    if (!id || existingIds.has(id) || !images || typeof images !== "object") continue;
    const data: PreservedImageSet = {};
    let size = 0;
    for (const field of ["customImage", "customImageSleeve", "customImageBox"] as const) {
      const value = images[field];
      if (typeof value !== "string" || !value) continue;
      let stored = value.startsWith("data:image/") ? await input.uploadImage(value, "catalog") : value;
      if (!stored) continue;
      if (stored.length > MAX_INLINE_IMAGE_BYTES || size + stored.length > MAX_INLINE_IMAGE_BYTES) {
        result.imagesSkipped.push(`${id}.${field}`);
        continue;
      }
      size += stored.length;
      data[field] = stored;
    }
    if (Object.keys(data).length === 0) continue;
    await imagesRef.doc(id).set(data, { merge: true });
    result.imagesCopied++;
  }
  if (result.imagesSkipped.length > 0) {
    log(`JSON migration: images too large to store and could not be uploaded: ${result.imagesSkipped.join(", ")}`);
  }
  log(`JSON migration: copied ${result.imagesCopied} preserved image sets`);

  await markerRef.set({
    version: MIGRATION_VERSION,
    completedAt: new Date().toISOString(),
    catalogSeeded: result.catalogSeeded,
    catalogUpdated: result.catalogUpdated,
    imagesCopied: result.imagesCopied,
    imagesSkipped: result.imagesSkipped,
  });
  return result;
}
