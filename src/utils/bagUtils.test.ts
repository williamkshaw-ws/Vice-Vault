import { describe, expect, it } from "vitest";
import {
  DEFAULT_SELECTED_VARIETY_ITEMS,
  DEFAULT_VARIETY_PACK_ITEMS,
  filterLegacyBalls,
  getBundleItemsForBall,
  safeJSONParse,
} from "./bagUtils";
import type { CatalogItem, GolfBall } from "../types";

const ball = (extra: Partial<GolfBall>): GolfBall =>
  ({
    id: "b1",
    model: "PRO",
    color: "White",
    quantity: 12,
    condition: "Brand New",
    customNumber: 1,
    notes: "",
    dateAdded: "2026-01-01",
    ...extra,
  }) as GolfBall;

describe("getBundleItemsForBall", () => {
  it("uses the ball's own bundle first", () => {
    const own = [{ catalogId: "X", qty: 2 }];
    expect(getBundleItemsForBall(ball({ bundleItems: own }))).toBe(own);
  });

  it("falls back to the catalog entry's bundle", () => {
    const catalog = [{ id: "C1", model: "PRO", color: "White", bundleItems: [{ catalogId: "Y", qty: 1 }] }] as CatalogItem[];
    expect(getBundleItemsForBall(ball({ catalogId: "C1" }), catalog)).toEqual([{ catalogId: "Y", qty: 1 }]);
  });

  it("splits a box evenly across catalog items grouped by color", () => {
    const catalog = [
      { id: "WW-RED", model: "PRO", name: "Winner", color: "Red", groupColor: true },
      { id: "WW-BLUE", model: "PRO", name: "Winner", color: "Blue", groupColor: true },
      { id: "WW-GOLD", model: "PRO", name: "Winner", color: "Gold", groupColor: true },
    ] as CatalogItem[];
    const box = ball({ packageType: "box", name: "Winner", quantity: 12, catalogId: "WW-BOX" });
    expect(getBundleItemsForBall(box, catalog)).toEqual([
      { catalogId: "WW-RED", qty: 4 },
      { catalogId: "WW-BLUE", qty: 4 },
      { catalogId: "WW-GOLD", qty: 4 },
    ]);
  });

  it("recognizes the well-known variety packs", () => {
    expect(getBundleItemsForBall(ball({ name: "Variety Pack", model: "MULTIPLE", color: "Multi" }))).toBe(
      DEFAULT_VARIETY_PACK_ITEMS
    );
    expect(getBundleItemsForBall(ball({ name: "Selected Variety", model: "MULTIPLE", color: "White" }))).toBe(
      DEFAULT_SELECTED_VARIETY_ITEMS
    );
  });

  it("returns nothing for an ordinary single ball", () => {
    expect(getBundleItemsForBall(ball({ name: "Standard" }))).toEqual([]);
  });
});

describe("filterLegacyBalls", () => {
  it("drops old versioned ids and empty rows, and migrates old Shag conditions", () => {
    const out = filterLegacyBalls([
      ball({ id: "keep", condition: "Shag" as any }),
      ball({ id: "old-V3" }),
      { model: "no id" },
      null,
    ]);
    expect(out.map((b) => b.id)).toEqual(["keep"]);
    expect(out[0].condition).toBe("Damaged");
  });

  it("returns an empty list for anything that isn't an array", () => {
    expect(filterLegacyBalls(null as any)).toEqual([]);
    expect(filterLegacyBalls({} as any)).toEqual([]);
  });
});

describe("safeJSONParse", () => {
  it("returns null instead of throwing on bad input", () => {
    const err = console.error;
    console.error = () => {};
    try {
      expect(safeJSONParse(null)).toBeNull();
      expect(safeJSONParse("{bad")).toBeNull();
    } finally {
      console.error = err;
    }
    expect(safeJSONParse('{"a":1}')).toEqual({ a: 1 });
  });
});
