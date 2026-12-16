// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Firebase is replaced with an in-memory fake: tests drive sign-in by calling
// the listener the hook registers with onAuthStateChanged.
const fb = vi.hoisted(() => ({
  listener: null as null | ((user: any) => void | Promise<void>),
  unsubscribe: vi.fn(),
  signOut: vi.fn(async () => {}),
  auth: { currentUser: null as any },
}));

vi.mock("firebase/auth", () => ({
  onAuthStateChanged: (_auth: unknown, cb: (user: any) => void) => {
    fb.listener = cb;
    return fb.unsubscribe;
  },
  signOut: fb.signOut,
}));

vi.mock("../firebase", () => ({
  auth: fb.auth,
  db: {},
}));

import { useAuth } from "./useAuth";

const fetchMock = vi.fn();

/** Simulates Firebase reporting a sign-in (or sign-out, with null). */
async function emitAuthState(user: any) {
  fb.auth.currentUser = user;
  await act(async () => {
    await fb.listener!(user);
  });
}

function firebaseUser(overrides: Record<string, unknown> = {}) {
  return {
    uid: "firebase-uid-123",
    email: "bill@example.com",
    emailVerified: true,
    displayName: "Bill",
    photoURL: null,
    getIdToken: vi.fn(async () => "id-token"),
    ...overrides,
  };
}

function jsonResponse(body: unknown, ok = true) {
  return { ok, status: ok ? 200 : 404, json: async () => body } as Response;
}

beforeEach(() => {
  localStorage.clear();
  fb.listener = null;
  fb.auth.currentUser = null;
  fb.signOut.mockClear();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useAuth", () => {
  it("starts loading, then shows signed out when Firebase reports no user", async () => {
    const { result } = renderHook(() => useAuth());
    expect(result.current.isAuthLoading).toBe(true);

    await emitAuthState(null);

    expect(result.current.isAuthLoading).toBe(false);
    expect(result.current.currentUser).toBeNull();
    expect(result.current.userProfile).toBeNull();
  });

  it("loads the profile from the API after a Firebase sign-in", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        uid: "firebase-uid-123",
        username: "bill",
        displayName: "Bill S",
        role: "admin",
        preferredColor: "#ff0000",
        email: "bill@example.com",
        emailVerified: true,
        wishlist: ["PRO-STANDARD-WHITE"],
      })
    );
    const { result } = renderHook(() => useAuth());

    await emitAuthState(firebaseUser());

    expect(fetchMock).toHaveBeenCalledWith("/api/users/firebase-uid-123/profile", {
      headers: { Authorization: "Bearer id-token" },
    });
    expect(result.current.isAuthLoading).toBe(false);
    expect(result.current.userProfile).toMatchObject({
      uid: "u-bill",
      username: "bill",
      displayName: "Bill S",
      role: "Admin",
      emailVerified: true,
      wishlist: ["PRO-STANDARD-WHITE"],
    });
    expect(result.current.accentColor).toBe("#ff0000");
  });

  it("builds a basic profile when the profile API has nothing for the user", async () => {
    fetchMock.mockResolvedValue(jsonResponse({ error: "not found" }, false));
    const { result } = renderHook(() => useAuth());

    await emitAuthState(firebaseUser({ displayName: null, email: "New.Golfer@example.com" }));

    expect(result.current.userProfile).toMatchObject({
      uid: "u-newgolfer",
      username: "newgolfer",
      role: "User",
      email: "New.Golfer@example.com",
      wishlist: [],
    });
  });

  it("still finishes loading if the profile request throws", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    fetchMock.mockRejectedValue(new Error("network down"));
    const { result } = renderHook(() => useAuth());

    await emitAuthState(firebaseUser());

    expect(result.current.isAuthLoading).toBe(false);
    expect(result.current.currentUser).not.toBeNull();
  });

  it("restores a saved username/password session straight away on launch", async () => {
    localStorage.setItem(
      "vice_vault_mock_user",
      JSON.stringify({ uid: "u-bill", username: "bill", displayName: "Bill", token: "mock.t.s", isMock: true })
    );
    fetchMock.mockResolvedValue(jsonResponse({ uid: "u-bill", username: "bill", displayName: "Bill" }));

    const { result } = renderHook(() => useAuth());

    expect(result.current.isAuthLoading).toBe(false);
    expect(result.current.userProfile).toMatchObject({ uid: "u-bill", username: "bill", role: "User" });
    // It then refreshes the profile using the saved session token.
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith("/api/users/u-bill/profile", {
        headers: { Authorization: "Bearer mock.t.s" },
      })
    );
  });

  it("drops a saved username/password session when a Firebase user signs in", async () => {
    localStorage.setItem("vice_vault_mock_user", JSON.stringify({ uid: "u-old", token: "mock.t.s", isMock: true }));
    fetchMock.mockResolvedValue(jsonResponse({}, false));
    renderHook(() => useAuth());

    await emitAuthState(firebaseUser());

    expect(localStorage.getItem("vice_vault_mock_user")).toBeNull();
  });

  it("signs a Firebase user out and clears their in-progress round", async () => {
    fetchMock.mockResolvedValue(jsonResponse({}, false));
    localStorage.setItem("vice_vault_active_round", "{}");
    localStorage.setItem("golf_ball_vault_active_round", "{}");
    const { result } = renderHook(() => useAuth());
    await emitAuthState(firebaseUser());

    await act(async () => {
      await result.current.handleSignOut();
    });

    expect(fb.signOut).toHaveBeenCalledTimes(1);
    expect(result.current.currentUser).toBeNull();
    expect(result.current.userProfile).toBeNull();
    expect(localStorage.getItem("vice_vault_active_round")).toBeNull();
    expect(localStorage.getItem("golf_ball_vault_active_round")).toBeNull();
  });

  it("stops listening to Firebase when unmounted", () => {
    const { unmount } = renderHook(() => useAuth());
    unmount();
    expect(fb.unsubscribe).toHaveBeenCalled();
  });
});
