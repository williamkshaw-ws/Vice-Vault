// @vitest-environment jsdom
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// No real Firebase or IndexedDB: the bag is loaded from localStorage and a faked /api.
const authState = vi.hoisted(() => ({ currentUser: null as any }));
vi.mock("../firebase", () => ({
  auth: authState,
  db: null,
  isFirebaseConfigured: false,
}));
vi.mock("../utils/storage", () => ({
  idbGet: vi.fn(async () => null),
  idbSet: vi.fn(async () => {}),
}));

import { useBallLocker } from "./useBallLocker";

const fetchMock = vi.fn();

const ball = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  catalogId: "PRO-STANDARD-WHITE",
  model: "PRO",
  color: "White",
  name: "Standard",
  quantity: 12,
  condition: "Brand New",
  customNumber: 1,
  notes: "",
  dateAdded: "2026-01-01T00:00:00.000Z",
  ...extra,
});

function jsonResponse(body: unknown, ok = true) {
  return { ok, status: ok ? 200 : 500, json: async () => body } as Response;
}

const firebaseUser = (uid: string) => ({ uid, getIdToken: async () => `token-for-${uid}` });

beforeEach(() => {
  localStorage.clear();
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
  authState.currentUser = null;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("useBallLocker as a guest", () => {
  it("loads the saved guest bag and cleans up legacy entries", () => {
    localStorage.setItem(
      "vice_vault_guest_v2",
      JSON.stringify([ball("b1", { condition: "Shag / Water Ball" }), ball("b2-V2"), null])
    );

    const { result } = renderHook(() => useBallLocker(null));

    expect(result.current.balls.map((b) => b.id)).toEqual(["b1"]);
    expect(result.current.balls[0].condition).toBe("Damaged");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("starts empty when the saved guest bag is corrupt", () => {
    localStorage.setItem("vice_vault_guest_v2", "{broken");
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { result } = renderHook(() => useBallLocker(null));
    expect(result.current.balls).toEqual([]);
  });

  it("saves changes to the guest bag on the device", () => {
    const { result } = renderHook(() => useBallLocker(null));
    act(() => result.current.setBalls([ball("new-ball")] as any));
    expect(JSON.parse(localStorage.getItem("vice_vault_guest_v2")!)).toHaveLength(1);
  });
});

describe("useBallLocker when signed in", () => {
  it("loads the bag from the server with the user's token and caches it", async () => {
    const user = firebaseUser("auth-uid");
    authState.currentUser = user;
    fetchMock.mockResolvedValue(jsonResponse({ balls: [ball("cloud-1"), ball("cloud-2")] }));

    const { result } = renderHook(() => useBallLocker(user, { uid: "u-bill", username: "bill" }));

    await waitFor(() => expect(result.current.isCloudDataLoaded).toBe(true));
    expect(fetchMock).toHaveBeenCalledWith("/api/users/u-bill/locker", {
      headers: { Authorization: "Bearer token-for-auth-uid" },
    });
    expect(result.current.balls.map((b) => b.id)).toEqual(["cloud-1", "cloud-2"]);
    expect(result.current.isLoadingCloudData).toBe(false);
    expect(JSON.parse(localStorage.getItem("vice_vault_bag_u-bill")!)).toHaveLength(2);
  });

  it("shows the cached bag right away, then replaces it with the server copy", async () => {
    localStorage.setItem("vice_vault_bag_u-bill", JSON.stringify([ball("cached")]));
    let resolveFetch!: (r: Response) => void;
    fetchMock.mockReturnValue(new Promise<Response>((r) => (resolveFetch = r)));
    const user = firebaseUser("auth-uid");
    authState.currentUser = user;

    const { result } = renderHook(() => useBallLocker(user, { uid: "u-bill" }));

    await waitFor(() => expect(result.current.balls.map((b) => b.id)).toEqual(["cached"]));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    await act(async () => resolveFetch(jsonResponse({ balls: [ball("fresh")] })));
    await waitFor(() => expect(result.current.balls.map((b) => b.id)).toEqual(["fresh"]));
  });

  it("uploads the cached bag when the server has none yet", async () => {
    localStorage.setItem("vice_vault_bag_u-bill", JSON.stringify([ball("local-only")]));
    const user = firebaseUser("auth-uid");
    authState.currentUser = user;
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) =>
      init?.method === "POST" ? jsonResponse({ success: true }) : jsonResponse({ balls: null })
    );

    const { result } = renderHook(() => useBallLocker(user, { uid: "u-bill" }));
    await waitFor(() => expect(result.current.isCloudDataLoaded).toBe(true));

    const post = fetchMock.mock.calls.find(([, init]) => init?.method === "POST");
    expect(post).toBeDefined();
    expect(post![0]).toBe("/api/users/u-bill/locker");
    expect(JSON.parse(post![1].body).balls.map((b: any) => b.id)).toEqual(["local-only"]);
    expect(result.current.balls.map((b) => b.id)).toEqual(["local-only"]);
  });

  it("keeps the cached bag if the server request fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    localStorage.setItem("vice_vault_bag_u-bill", JSON.stringify([ball("cached")]));
    const user = firebaseUser("auth-uid");
    authState.currentUser = user;
    fetchMock.mockRejectedValue(new Error("offline"));

    const { result } = renderHook(() => useBallLocker(user, { uid: "u-bill" }));
    await waitFor(() => expect(result.current.isCloudDataLoaded).toBe(true));
    expect(result.current.balls.map((b) => b.id)).toEqual(["cached"]);
  });

  it("never shows one account's bag to the next account that signs in", async () => {
    const alice = firebaseUser("alice-auth");
    const bob = firebaseUser("bob-auth");
    authState.currentUser = alice;
    fetchMock.mockResolvedValueOnce(jsonResponse({ balls: [ball("alice-ball")] }));

    const { result, rerender } = renderHook(
      ({ user, profile }) => useBallLocker(user, profile),
      { initialProps: { user: alice, profile: { uid: "u-alice" } } }
    );
    await waitFor(() => expect(result.current.balls.map((b) => b.id)).toEqual(["alice-ball"]));

    // Bob signs in on the same device; his request hasn't come back yet.
    authState.currentUser = bob;
    fetchMock.mockReturnValueOnce(new Promise(() => {}));
    rerender({ user: bob, profile: { uid: "u-bob" } });

    expect(result.current.balls).toEqual([]);
    expect(result.current.isCloudDataLoaded).toBe(false);
    await waitFor(() =>
      expect(fetchMock).toHaveBeenLastCalledWith("/api/users/u-bob/locker", {
        headers: { Authorization: "Bearer token-for-bob-auth" },
      })
    );
  });
});
