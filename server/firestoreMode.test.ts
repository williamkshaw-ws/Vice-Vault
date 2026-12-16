import fs from "fs";
import path from "path";
import request from "supertest";
import type { Express } from "express";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { FakeFirestore } from "./testing/fakeFirestore";

// Runs server.ts the way production does: with Firebase Admin initialized, so Firestore
// (here an in-memory fake) is the data store. Nothing should be read from or written to
// the JSON files except the one-time import of the bundled data/ files.
const fake = vi.hoisted(() => ({ db: null as any, uploads: [] as string[] }));

vi.mock("firebase-admin", async () => {
  const { FakeFirestore, DELETE_FIELD } = await import("./testing/fakeFirestore");
  fake.db = new FakeFirestore();
  const firestore = Object.assign(() => fake.db, { FieldValue: { delete: () => DELETE_FIELD } });
  const bucket = {
    name: "test-bucket",
    file: (name: string) => ({
      save: async () => {
        fake.uploads.push(name);
      },
      makePublic: async () => {},
    }),
  };
  const admin = {
    initializeApp: () => ({}),
    credential: { cert: () => ({}) },
    firestore,
    storage: () => ({ bucket: () => bucket }),
    auth: () => {
      throw new Error("Firebase Auth is not available in tests");
    },
  };
  return { default: admin, ...admin };
});

let app: Express;
let db: FakeFirestore;
let generateMockToken: (uid: string) => string;
const bearer = (uid: string) => ({ Authorization: `Bearer ${generateMockToken(uid)}` });
const bundledCatalog = JSON.parse(fs.readFileSync(path.join(process.cwd(), "data", "catalog.json"), "utf-8"));

const fileWrites: string[] = [];

beforeAll(async () => {
  process.env.VERCEL = "1";
  process.env.SHARE_SECRET = "test-share-secret";
  process.env.FIREBASE_SERVICE_ACCOUNT = JSON.stringify({ project_id: "test-project" });
  delete process.env.RESEND_API_KEY;
  delete process.env.SMTP_HOST;
  delete process.env.IMGBB_API_KEY;

  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});

  ({ generateMockToken } = await import("./authUtils"));
  app = (await import("../server")).default;
  db = fake.db;
  // Production has this profile: admin access comes only from its "Admin" role.
  await db.collection("users").doc("u-admin").set({ uid: "u-admin", username: "admin", role: "Admin" });
  await db.collection("users").doc("u-impostor").set({ uid: "u-impostor", username: "admin", email: "admin@vault.com", role: "User" });
}, 60_000);

// Every test also checks that the server kept away from the JSON files.
const writeSpies = () => {
  for (const fn of ["writeFileSync", "renameSync", "unlinkSync"] as const) {
    vi.spyOn(fs, fn).mockImplementation(((p: any) => {
      fileWrites.push(`${fn} ${p}`);
    }) as any);
  }
};
afterEach(() => {
  expect(fileWrites).toEqual([]);
  db.failWrites = false;
});

describe("one-time import of the bundled JSON data", () => {
  it("seeds the empty catalog from data/catalog.json and records that it ran", async () => {
    writeSpies();
    const res = await request(app).get("/api/catalog");
    expect(res.status).toBe(200);
    expect(res.body).toHaveLength(bundledCatalog.length);

    const grouped = bundledCatalog.find((c: any) => c.groupColor === true);
    expect(res.body.find((c: any) => c.id === grouped.id).groupColor).toBe(true);
    expect(db.read(`catalog/${grouped.id}`)?.groupColor).toBe(true);
    expect(db.read("app_meta/json_data_migration")).toMatchObject({ version: 1 });
  });

  it("copies saved catalog images into Firestore, uploading inline ones to Storage", async () => {
    writeSpies();
    const preserved = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), "data", "preserved_images.json"), "utf-8")
    );
    const [id, images] = Object.entries<any>(preserved).find(([, v]) =>
      String(v.customImage).startsWith("https://")
    )!;
    expect(db.read(`preserved_images/${id}`)?.customImage).toBe(images.customImage);

    const inlineIds = Object.entries<any>(preserved)
      .filter(([, v]) => Object.values(v).some(x => String(x).startsWith("data:image/")))
      .map(([k]) => k);
    expect(inlineIds.length).toBeGreaterThan(0);
    for (const inlineId of inlineIds) {
      const stored = db.read(`preserved_images/${inlineId}`) ?? {};
      for (const value of Object.values(stored)) {
        expect(String(value).startsWith("data:")).toBe(false);
      }
    }
    expect(fake.uploads.length).toBeGreaterThan(0);
  });
});

describe("catalog reads and writes go to Firestore only", () => {
  it("shows the Firestore value of grouping flags, not the bundled file's", async () => {
    writeSpies();
    const grouped = bundledCatalog.find((c: any) => c.groupColor === true);
    await db.collection("catalog").doc(grouped.id).set({ groupColor: false }, { merge: true });

    const res = await request(app).get("/api/catalog");
    expect(res.body.find((c: any) => c.id === grouped.id).groupColor).toBe(false);
  });

  it("restores a design's saved images from Firestore when it is re-added", async () => {
    writeSpies();
    const id = "TESTMODEL-TESTNAME-TESTCOLOR";
    await db.collection("preserved_images").doc(id).set({ customImage: "https://img.example/saved.png" });

    const res = await request(app)
      .post("/api/catalog")
      .set(bearer("u-admin"))
      .send({ model: "TestModel", name: "TestName", color: "TestColor" });
    expect(res.status).toBe(201);
    expect(res.body.id).toBe(id);
    expect(res.body.customImage).toBe("https://img.example/saved.png");
    expect(db.read(`catalog/${id}`)?.customImage).toBe("https://img.example/saved.png");
  });

  it("returns a 500 instead of pretending to save when Firestore is down", async () => {
    writeSpies();
    db.failWrites = true;
    const res = await request(app)
      .post("/api/catalog")
      .set(bearer("u-admin"))
      .send({ model: "Down", name: "Down", color: "Down" });
    expect(res.status).toBe(500);
    expect(res.body.error).toBeTruthy();
  });

  it("refuses admin actions to a user whose role is not Admin, whatever their username or email", async () => {
    writeSpies();
    const res = await request(app).post("/api/catalog/clear").set(bearer("u-impostor"));
    expect(res.status).toBe(403);
  });

  it("keeps the catalog empty after an admin clears it", async () => {
    writeSpies();
    const clear = await request(app).post("/api/catalog/clear").set(bearer("u-admin"));
    expect(clear.status).toBe(200);
    const res = await request(app).get("/api/catalog");
    expect(res.body).toEqual([]);
  });
});

describe("bags and rounds go to Firestore only", () => {
  it("saves and loads a bag", async () => {
    writeSpies();
    const balls = [{ id: "ball-1", catalogId: "X", model: "PRO", color: "White", quantity: 3 }];
    const save = await request(app).post("/api/users/u-admin/locker").set(bearer("u-admin")).send({ balls });
    expect(save.status).toBe(200);
    expect(db.read("users/u-admin/data/locker")).toEqual({ balls });

    const load = await request(app).get("/api/users/u-admin/locker").set(bearer("u-admin"));
    expect(load.body.balls).toEqual(balls);
  });

  it("returns a 500 when a bag cannot be saved", async () => {
    writeSpies();
    db.failWrites = true;
    const save = await request(app)
      .post("/api/users/u-admin/locker")
      .set(bearer("u-admin"))
      .send({ balls: [] });
    expect(save.status).toBe(500);
  });

  it("saves and loads rounds", async () => {
    writeSpies();
    const roundHistory = [{ id: "r1", course: "Home", ballsLost: 2 }];
    const save = await request(app)
      .post("/api/users/u-admin/rounds")
      .set(bearer("u-admin"))
      .send({ activeRound: null, roundHistory });
    expect(save.status).toBe(200);

    const load = await request(app).get("/api/users/u-admin/rounds").set(bearer("u-admin"));
    expect(load.body.roundHistory).toEqual(roundHistory);
    expect(load.body.hasData).toBe(true);
  });
});
