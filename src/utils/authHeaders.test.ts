// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const firebaseMock = vi.hoisted(() => ({
  auth: { currentUser: null as null | { getIdToken: () => Promise<string> } },
}));
vi.mock("../firebase", () => firebaseMock);

import { getAuthHeaders } from "./authHeaders";

beforeEach(() => {
  localStorage.clear();
  firebaseMock.auth.currentUser = null;
});

describe("getAuthHeaders", () => {
  it("sends no Authorization header when nobody is signed in", async () => {
    expect(await getAuthHeaders()).toEqual({});
  });

  it("keeps extra headers the caller passes in", async () => {
    expect(await getAuthHeaders({ "Content-Type": "application/json" })).toEqual({
      "Content-Type": "application/json",
    });
  });

  it("uses the Firebase ID token for a Firebase user", async () => {
    firebaseMock.auth.currentUser = { getIdToken: vi.fn().mockResolvedValue("firebase-id-token") };
    expect(await getAuthHeaders()).toEqual({ Authorization: "Bearer firebase-id-token" });
  });

  it("prefers the saved session token for a username/password sign-in", async () => {
    localStorage.setItem("vice_vault_mock_user", JSON.stringify({ uid: "u-bill", token: "mock.abc.def" }));
    const getIdToken = vi.fn().mockResolvedValue("firebase-id-token");
    firebaseMock.auth.currentUser = { getIdToken };
    expect(await getAuthHeaders()).toEqual({ Authorization: "Bearer mock.abc.def" });
    expect(getIdToken).not.toHaveBeenCalled();
  });

  it("falls back to Firebase when the saved session is corrupt", async () => {
    localStorage.setItem("vice_vault_mock_user", "{not json");
    firebaseMock.auth.currentUser = { getIdToken: vi.fn().mockResolvedValue("firebase-id-token") };
    expect(await getAuthHeaders()).toEqual({ Authorization: "Bearer firebase-id-token" });
  });

  it("sends no token rather than failing when Firebase can't refresh one", async () => {
    firebaseMock.auth.currentUser = { getIdToken: vi.fn().mockRejectedValue(new Error("offline")) };
    expect(await getAuthHeaders()).toEqual({});
  });
});
