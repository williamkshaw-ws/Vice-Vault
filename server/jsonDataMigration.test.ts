import { describe, expect, it, vi } from "vitest";
import {
  MIGRATION_COLLECTION,
  MIGRATION_DOC_ID,
  catalogOverridePatch,
  migrateJsonDataToFirestore,
  type JsonMigrationInput,
} from "./jsonDataMigration";
import { FakeFirestore } from "./testing/fakeFirestore";

const upload = vi.fn(async (value: string) =>
  value.startsWith("data:image/") ? "https://storage.example/uploaded.png" : value
);

function input(overrides: Partial<JsonMigrationInput> = {}): JsonMigrationInput {
  return {
    loadBundledCatalog: () => [],
    loadBundledPreservedImages: () => ({}),
    uploadImage: upload,
    ...overrides,
  };
}

const run = (db: FakeFirestore, i: JsonMigrationInput) => migrateJsonDataToFirestore(db as any, i);

describe("catalogOverridePatch", () => {
  it("copies the file values the catalog API used to prefer over Firestore", () => {
    expect(
      catalogOverridePatch(
        { groupColor: false, bundleItems: [], rarity: "rare" },
        {
          id: "x",
          groupColor: true,
          groupVariation: false,
          bundleItems: [{ catalogId: "y", qty: 2 }],
          rarity: "common",
        }
      )
    ).toEqual({
      groupColor: true,
      groupVariation: false,
      bundleItems: [{ catalogId: "y", qty: 2 }],
      // Firestore's rarity already won before, so it is left alone.
    });
  });

  it("changes nothing when Firestore already matches or the file has no value", () => {
    expect(catalogOverridePatch({ groupColor: true }, { id: "x", groupColor: true, bundleItems: [] })).toEqual({});
    expect(catalogOverridePatch({}, { id: "x" })).toEqual({});
  });

  it("fills in rarity only when Firestore has none", () => {
    expect(catalogOverridePatch({}, { id: "x", rarity: "limited" })).toEqual({ rarity: "limited" });
  });
});

describe("migrateJsonDataToFirestore", () => {
  it("seeds an empty Firestore catalog from the bundled catalog", async () => {
    const db = new FakeFirestore();
    const result = await run(
      db,
      input({
        loadBundledCatalog: () => [
          { id: "a", model: "Pro", color: "White", groupColor: true, notes: undefined },
          { id: "b", model: "Pro", color: "Lime" },
        ],
      })
    );
    expect(result.catalogSeeded).toBe(2);
    expect(db.read("catalog/a")).toEqual({ model: "Pro", color: "White", groupColor: true });
    expect(db.read("catalog/b")).toEqual({ model: "Pro", color: "Lime" });
  });

  it("applies file overrides to existing designs without touching anything else", async () => {
    const db = new FakeFirestore();
    db.docs.set("catalog/a", { model: "Pro", groupColor: false, customImage: "https://img/a.png" });
    db.docs.set("catalog/only-in-firestore", { model: "Tour" });
    const result = await run(
      db,
      input({
        loadBundledCatalog: () => [
          { id: "a", groupColor: true, groupVariation: true },
          { id: "only-in-file", model: "Old" },
        ],
      })
    );
    expect(result.catalogSeeded).toBe(0);
    expect(result.catalogUpdated).toBe(1);
    expect(db.read("catalog/a")).toEqual({
      model: "Pro",
      groupColor: true,
      groupVariation: true,
      customImage: "https://img/a.png",
    });
    expect(db.read("catalog/only-in-firestore")).toEqual({ model: "Tour" });
    // Designs deleted from Firestore are not brought back.
    expect(db.read("catalog/only-in-file")).toBeUndefined();
  });

  it("copies preserved images that Firestore lacks, uploading inline images first", async () => {
    const db = new FakeFirestore();
    db.docs.set("catalog/a", { model: "Pro" });
    db.docs.set("preserved_images/kept", { customImage: "https://firestore/kept.png" });
    const result = await run(
      db,
      input({
        loadBundledPreservedImages: () => ({
          kept: { customImage: "https://file/stale.png" },
          url: { customImage: "https://file/ball.png", customImageBox: "https://file/box.png" },
          inline: { customImage: "data:image/png;base64,AAAA" },
          huge: { customImage: `https://file/${"x".repeat(1024 * 1024)}` },
        }),
      })
    );
    expect(result.imagesCopied).toBe(2);
    expect(result.imagesSkipped).toEqual(["huge.customImage"]);
    expect(db.read("preserved_images/kept")).toEqual({ customImage: "https://firestore/kept.png" });
    expect(db.read("preserved_images/url")).toEqual({
      customImage: "https://file/ball.png",
      customImageBox: "https://file/box.png",
    });
    expect(db.read("preserved_images/inline")).toEqual({ customImage: "https://storage.example/uploaded.png" });
    expect(db.read("preserved_images/huge")).toBeUndefined();
  });

  it("records a marker and does not run a second time", async () => {
    const db = new FakeFirestore();
    const data = input({ loadBundledCatalog: () => [{ id: "a", model: "Pro" }] });
    await run(db, data);
    expect(db.read(`${MIGRATION_COLLECTION}/${MIGRATION_DOC_ID}`)).toMatchObject({ version: 1, catalogSeeded: 1 });

    // An admin clears the catalog afterwards; the import must not refill it.
    db.docs.delete("catalog/a");
    const second = await run(db, data);
    expect(second.skipped).toBe(true);
    expect(db.read("catalog/a")).toBeUndefined();
  });

  it("leaves no marker when it fails, so it is retried", async () => {
    const db = new FakeFirestore();
    db.failWrites = true;
    await expect(run(db, input({ loadBundledCatalog: () => [{ id: "a" }] }))).rejects.toThrow();
    expect(db.read(`${MIGRATION_COLLECTION}/${MIGRATION_DOC_ID}`)).toBeUndefined();
  });
});

describe("migrateJsonDataToFirestore once done", () => {
  it("does not load the bundled files again", async () => {
    const db = new FakeFirestore();
    db.docs.set(`${MIGRATION_COLLECTION}/${MIGRATION_DOC_ID}`, { version: 1 });
    const loadImages = vi.fn(() => ({}));
    const result = await run(db, input({ loadBundledPreservedImages: loadImages }));
    expect(result.skipped).toBe(true);
    expect(loadImages).not.toHaveBeenCalled();
  });
});
