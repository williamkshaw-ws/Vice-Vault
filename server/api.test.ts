import crypto from "crypto";
import fs from "fs";
import path from "path";
import request from "supertest";
import type { Express } from "express";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

// Never let the API tests reach a real Firebase project, even if a developer has
// service-account.json or FIREBASE_SERVICE_ACCOUNT set locally. With initializeApp
// failing, server.ts falls back to its local JSON-file storage.
const fail = vi.hoisted(() => () => {
  throw new Error("firebase-admin is disabled in tests");
});
vi.mock("firebase-admin/app", () => ({ initializeApp: fail, cert: () => ({}) }));
vi.mock("firebase-admin/auth", () => ({ getAuth: fail }));
vi.mock("firebase-admin/firestore", () => ({ getFirestore: fail, FieldValue: { delete: fail } }));
vi.mock("firebase-admin/storage", () => ({ getStorage: fail }));

const ADMIN_PASSWORD = "Test-Admin-Pass1!";
// Unique per run so tests never collide with leftover data.
const runId = crypto.randomBytes(4).toString("hex");
const ALICE = `u-alice${runId}`;
const BOB = `u-bob${runId}`;

let app: Express;
let generateMockToken: (uid: string) => string;
const createdFiles: string[] = [];

const bearer = (uid: string) => ({ Authorization: `Bearer ${generateMockToken(uid)}` });

beforeAll(async () => {
  // VERCEL=1 stops server.ts from calling app.listen() and keeps its writes under /tmp/data.
  process.env.VERCEL = "1";
  process.env.INITIAL_ADMIN_PASSWORD = ADMIN_PASSWORD;
  process.env.SHARE_SECRET = "test-share-secret";
  delete process.env.FIREBASE_SERVICE_ACCOUNT;
  delete process.env.RESEND_API_KEY;
  delete process.env.SMTP_HOST;

  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});

  ({ generateMockToken } = await import("./authUtils"));
  app = (await import("../server")).default;
}, 60_000);

afterAll(() => {
  for (const uid of [ALICE, BOB]) {
    createdFiles.push(path.join("/tmp/data/users_data", `${uid}.json`));
  }
  for (const f of createdFiles) {
    try {
      fs.unlinkSync(f);
    } catch {}
  }
});

describe("POST /api/auth/signin", () => {
  it("requires both an identifier and a password", async () => {
    const res = await request(app).post("/api/auth/signin").send({ email: "admin" });
    expect(res.status).toBe(400);
  });

  it("rejects a wrong password without saying which part was wrong", async () => {
    const res = await request(app)
      .post("/api/auth/signin")
      .send({ email: "admin", password: "Wrong-Pass1!" });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid email/username or password.");
    expect(res.body.token).toBeUndefined();
  });

  it("rejects an unknown user with the same message", async () => {
    const res = await request(app)
      .post("/api/auth/signin")
      .send({ email: `nobody${runId}@example.com`, password: ADMIN_PASSWORD });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe("Invalid email/username or password.");
  });

  it("signs in by username or email and returns a working session token", async () => {
    for (const identifier of ["Admin", "admin@vault.com"]) {
      const res = await request(app)
        .post("/api/auth/signin")
        .send({ email: identifier, password: ADMIN_PASSWORD });
      expect(res.status).toBe(200);
      expect(res.body.uid).toBe("u-admin");
      expect(res.body.password).toBeUndefined();
      expect(res.body.token).toMatch(/^mock\./);

      // The token it hands back is accepted on a protected route.
      const locker = await request(app)
        .get("/api/users/u-admin/locker")
        .set("Authorization", `Bearer ${res.body.token}`);
      expect(locker.status).toBe(200);
    }
  });
});

describe("locker (bag) API access control", () => {
  it("refuses requests with no sign-in", async () => {
    expect((await request(app).get(`/api/users/${ALICE}/locker`)).status).toBe(403);
    expect(
      (await request(app).post(`/api/users/${ALICE}/locker`).send({ balls: [] })).status
    ).toBe(403);
  });

  it("refuses a forged session token", async () => {
    const res = await request(app)
      .get(`/api/users/${ALICE}/locker`)
      .set("Authorization", "Bearer mock.eyJ1aWQiOiJ1LWFkbWluIn0.bad-signature");
    expect(res.status).toBe(403);
  });

  it("refuses an unsigned Firebase-style token in production", async () => {
    const header = Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url");
    const payload = Buffer.from(
      JSON.stringify({ sub: ALICE, exp: Math.floor(Date.now() / 1000) + 3600 })
    ).toString("base64url");
    const prev = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const res = await request(app)
        .get(`/api/users/${ALICE}/locker`)
        .set("Authorization", `Bearer ${header}.${payload}.sig`);
      expect(res.status).toBe(403);
    } finally {
      process.env.NODE_ENV = prev;
    }
  });

  it("lets a user save and load their own bag", async () => {
    const balls = [
      { id: "ball-1", catalogId: "PRO-STANDARD-WHITE", model: "PRO", color: "White", quantity: 12 },
    ];
    const save = await request(app)
      .post(`/api/users/${ALICE}/locker`)
      .set(bearer(ALICE))
      .send({ balls });
    expect(save.status).toBe(200);
    expect(save.body).toEqual({ success: true });

    const load = await request(app).get(`/api/users/${ALICE}/locker`).set(bearer(ALICE));
    expect(load.status).toBe(200);
    expect(load.body.balls).toEqual(balls);
  });

  it("stops one user from reading or overwriting another user's bag", async () => {
    const read = await request(app).get(`/api/users/${ALICE}/locker`).set(bearer(BOB));
    expect(read.status).toBe(403);

    const write = await request(app)
      .post(`/api/users/${ALICE}/locker`)
      .set(bearer(BOB))
      .send({ balls: [] });
    expect(write.status).toBe(403);

    // Alice's bag is untouched.
    const load = await request(app).get(`/api/users/${ALICE}/locker`).set(bearer(ALICE));
    expect(load.body.balls).toHaveLength(1);
  });

  it("lets an admin read another user's bag", async () => {
    const res = await request(app).get(`/api/users/${ALICE}/locker`).set(bearer("u-admin"));
    expect(res.status).toBe(200);
    expect(res.body.balls).toHaveLength(1);
  });

  it("validates the bag payload", async () => {
    const notArray = await request(app)
      .post(`/api/users/${ALICE}/locker`)
      .set(bearer(ALICE))
      .send({ balls: "nope" });
    expect(notArray.status).toBe(400);

    const tooBig = await request(app)
      .post(`/api/users/${ALICE}/locker`)
      .set(bearer(ALICE))
      .send({ balls: Array.from({ length: 5001 }, (_, i) => ({ id: `b${i}` })) });
    expect(tooBig.status).toBe(400);
  });
});

describe("catalog API in local file mode", () => {
  it("serves the bundled catalog with default grouping fields filled in", async () => {
    const res = await request(app).get("/api/catalog");
    expect(res.status).toBe(200);
    expect(res.body.length).toBeGreaterThan(0);
    for (const item of res.body) {
      expect(typeof item.groupColor).toBe("boolean");
      expect(typeof item.groupVariation).toBe("boolean");
      expect(Array.isArray(item.bundleItems)).toBe(true);
      expect(item.rarity).toBeTruthy();
    }
  });

  it("answers malformed JSON with a 400, not a 500", async () => {
    const res = await request(app)
      .post("/api/catalog")
      .set("Content-Type", "application/json")
      .send("{not json");
    expect(res.status).toBe(400);
  });
});
