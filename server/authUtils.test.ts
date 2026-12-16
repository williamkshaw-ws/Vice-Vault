import crypto from "crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  cleanUsernameString,
  decryptUsername,
  encryptUsername,
  generateMockToken,
  generateResetToken,
  generateVerifyEmailToken,
  hashPassword,
  isDisposableEmail,
  isStrongPassword,
  isValidEmailFormat,
  maskEmail,
  verifyEmailToken,
  verifyMockToken,
  verifyPassword,
  verifyResetToken,
} from "./authUtils";

afterEach(() => {
  vi.useRealTimers();
});

describe("session tokens", () => {
  it("round-trips a uid through a signed session token", () => {
    const token = generateMockToken("u-alice");
    expect(token.startsWith("mock.")).toBe(true);
    expect(verifyMockToken(token)).toBe("u-alice");
  });

  it("rejects a token whose payload was changed to impersonate another user", () => {
    const [prefix, , signature] = generateMockToken("u-alice").split(".");
    const forgedPayload = Buffer.from(
      JSON.stringify({ uid: "u-admin", exp: Date.now() + 60_000 })
    ).toString("base64url");
    expect(verifyMockToken(`${prefix}.${forgedPayload}.${signature}`)).toBeNull();
  });

  it("rejects a token signed with a different secret", () => {
    const payload = Buffer.from(
      JSON.stringify({ uid: "u-alice", exp: Date.now() + 60_000 })
    ).toString("base64url");
    const badSig = crypto.createHmac("sha256", "not-the-secret").update(payload).digest("base64url");
    expect(verifyMockToken(`mock.${payload}.${badSig}`)).toBeNull();
  });

  it("rejects a session token once it is older than 24 hours", () => {
    vi.useFakeTimers();
    const token = generateMockToken("u-alice");
    vi.advanceTimersByTime(24 * 60 * 60 * 1000 + 1);
    expect(verifyMockToken(token)).toBeNull();
  });

  it("does not accept one kind of token as another", () => {
    const reset = generateResetToken("alice@example.com");
    expect(verifyMockToken(reset)).toBeNull();
    expect(verifyEmailToken(reset)).toBeNull();
  });

  it("rejects malformed tokens without throwing", () => {
    for (const t of ["", "mock", "mock..", "mock.abc.def", "a.b.c.d"]) {
      expect(verifyMockToken(t)).toBeNull();
    }
  });
});

describe("password reset and email verification tokens", () => {
  it("normalizes the email and round-trips it", () => {
    expect(verifyResetToken(generateResetToken("  Alice@Example.COM "))).toBe("alice@example.com");
    expect(verifyEmailToken(generateVerifyEmailToken("Bob@Example.com"))).toBe("bob@example.com");
  });

  it("expires reset tokens after one hour", () => {
    vi.useFakeTimers();
    const token = generateResetToken("alice@example.com");
    vi.advanceTimersByTime(60 * 60 * 1000 - 1000);
    expect(verifyResetToken(token)).toBe("alice@example.com");
    vi.advanceTimersByTime(2000);
    expect(verifyResetToken(token)).toBeNull();
  });
});

describe("passwords", () => {
  it("verifies the right password and rejects a wrong one", () => {
    const stored = hashPassword("Correct-Horse1!");
    expect(stored.split(":")).toHaveLength(3);
    expect(verifyPassword("Correct-Horse1!", stored)).toBe(true);
    expect(verifyPassword("correct-horse1!", stored)).toBe(false);
  });

  it("salts each hash so equal passwords store differently", () => {
    expect(hashPassword("Same-Pass1!")).not.toBe(hashPassword("Same-Pass1!"));
  });

  it("still verifies legacy two-part hashes made with 1,000 iterations", () => {
    const salt = "legacysalt";
    const hash = crypto.pbkdf2Sync("Old-Pass1!", salt, 1000, 64, "sha512").toString("hex");
    expect(verifyPassword("Old-Pass1!", `${salt}:${hash}`)).toBe(true);
    expect(verifyPassword("Wrong-Pass1!", `${salt}:${hash}`)).toBe(false);
  });

  it("refuses stored hashes with missing parts or out-of-range iteration counts", () => {
    expect(verifyPassword("x", "")).toBe(false);
    expect(verifyPassword("x", "nocolon")).toBe(false);
    expect(verifyPassword("x", "1:salt:hash")).toBe(false);
    expect(verifyPassword("x", "99999999:salt:hash")).toBe(false);
    expect(verifyPassword("x", "a:b:c:d")).toBe(false);
  });

  it("requires length, upper, lower, digit and symbol for a strong password", () => {
    expect(isStrongPassword("Abcdef1!")).toBe(true);
    expect(isStrongPassword("Abcde1!")).toBe(false); // too short
    expect(isStrongPassword("abcdef1!")).toBe(false); // no upper
    expect(isStrongPassword("ABCDEF1!")).toBe(false); // no lower
    expect(isStrongPassword("Abcdefg!")).toBe(false); // no digit
    expect(isStrongPassword("Abcdefg1")).toBe(false); // no symbol
  });
});

describe("share links", () => {
  it("encrypts usernames so the same name gives a different link each time", () => {
    const a = encryptUsername("bill");
    const b = encryptUsername("bill");
    expect(a).not.toBe(b);
    expect(decryptUsername(a)).toBe("bill");
    expect(decryptUsername(b)).toBe("bill");
  });

  it("returns null for tampered or junk share tokens", () => {
    const [iv] = encryptUsername("bill").split(".");
    expect(decryptUsername(`${iv}.AAAA`)).toBeNull();
    expect(decryptUsername("not-a-token")).toBeNull();
  });
});

describe("sign-up input helpers", () => {
  it("cleans usernames to lowercase letters, digits and underscores", () => {
    expect(cleanUsernameString("  Bill.Shaw-99 ")).toBe("billshaw99");
    expect(cleanUsernameString("Bill_S@example.com")).toBe("bill_s");
  });

  it("validates email format", () => {
    expect(isValidEmailFormat("a@b.co")).toBe(true);
    expect(isValidEmailFormat("no-at-sign.com")).toBe(false);
    expect(isValidEmailFormat("a b@c.com")).toBe(false);
  });

  it("flags disposable email domains", () => {
    expect(isDisposableEmail("x@Mailinator.com")).toBe(true);
    expect(isDisposableEmail("x@gmail.com")).toBe(false);
  });

  it("masks emails for display", () => {
    expect(maskEmail("alice@example.com")).toBe("a***e@example.com");
    expect(maskEmail("al@example.com")).toBe("a***@example.com");
    expect(maskEmail("garbage")).toBe("***");
  });
});
