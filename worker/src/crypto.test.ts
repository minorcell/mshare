import { afterEach, describe, expect, it, vi } from "vitest";
import {
  decryptToken,
  encryptToken,
  randomHex,
  randomToken,
  signAdminSession,
  signShareSession,
  timingSafeEqual,
  TOKEN_ALPHABET,
  verifyAdminSession,
  verifyShareSession,
} from "./crypto.ts";

describe("crypto", () => {
  describe("randomHex", () => {
    it("默认生成 24 位小写十六进制字符串且每次结果不同", () => {
      const a = randomHex();
      const b = randomHex();

      expect(a).toMatch(/^[0-9a-f]{24}$/);
      expect(b).toMatch(/^[0-9a-f]{24}$/);
      expect(a).not.toBe(b);
    });

    it("支持自定义字节长度", () => {
      expect(randomHex(4)).toMatch(/^[0-9a-f]{8}$/);
      expect(randomHex(16)).toMatch(/^[0-9a-f]{32}$/);
    });
  });

  describe("randomToken", () => {
    const SHORT_TOKEN_RE = /^[2-9A-HJ-NP-Za-km-z]+$/;

    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("generates a 12-char unambiguous token by default with zero ambiguous chars and high uniqueness", () => {
      expect(TOKEN_ALPHABET).not.toMatch(/[0OIl1]/);

      const seen = new Set<string>();
      for (let i = 0; i < 64; i += 1) {
        const tok = randomToken();
        expect(tok).toHaveLength(12);
        expect(tok).toMatch(SHORT_TOKEN_RE);
        expect(tok).not.toMatch(/[0OIl1]/);
        seen.add(tok);
      }
      expect(seen.size).toBe(64);
    });

    it("supports custom token lengths", () => {
      const shortTok = randomToken(6);
      const longTok = randomToken(20);

      expect(shortTok).toHaveLength(6);
      expect(shortTok).toMatch(SHORT_TOKEN_RE);
      expect(longTok).toHaveLength(20);
      expect(longTok).toMatch(SHORT_TOKEN_RE);
    });

    it("uses rejection sampling to discard bytes >= threshold and retry until full length is reached", () => {
      let callCount = 0;
      const getRandomValuesSpy = vi
        .spyOn(crypto, "getRandomValues")
        .mockImplementation((array: ArrayBufferView) => {
          const bytes = new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
          callCount += 1;
          if (callCount === 1) {
            // Fill entire first batch with rejected values (>= 232 and exact boundary >= 228)
            for (let i = 0; i < bytes.length; i += 1) {
              bytes[i] = i % 2 === 0 ? 232 + (i % 24) : 228 + (i % 28);
            }
          } else {
            // Second batch mixes rejected bytes (>= 232) and valid bytes (< 228)
            bytes.fill(240);
            bytes[0] = 255;
            bytes[1] = 0;
            bytes[2] = 232;
            bytes[3] = 1;
            bytes[4] = 57; // wraps modulo 57 -> index 0
            bytes[5] = 227; // highest accepted byte -> 227 % 57 = 56 (last char in alphabet)
          }
          return array;
        });

      const tok = randomToken(4);

      expect(getRandomValuesSpy).toHaveBeenCalledTimes(2);
      expect(tok).toBe(
        TOKEN_ALPHABET[0] + TOKEN_ALPHABET[1] + TOKEN_ALPHABET[0] + TOKEN_ALPHABET[56],
      );
      expect(tok).toMatch(SHORT_TOKEN_RE);
    });
  });

  describe("timingSafeEqual", () => {
    it("相同非空字符串返回 true", () => {
      expect(timingSafeEqual("secret-token-123", "secret-token-123")).toBe(true);
    });

    it("空字符串或长度不等或内容不同时返回 false", () => {
      expect(timingSafeEqual("", "")).toBe(false);
      expect(timingSafeEqual("abc", "")).toBe(false);
      expect(timingSafeEqual("", "abc")).toBe(false);
      expect(timingSafeEqual("abc", "abcd")).toBe(false);
      expect(timingSafeEqual("abc", "abd")).toBe(false);
    });
  });

  describe("encryptToken / decryptToken", () => {
    it("能够正确加密并解密 ASCII 与中文口令，且相同明文每次密文不同", async () => {
      const secret = "master-admin-secret";
      const plain = "口令-token-2026!";

      const cipher1 = await encryptToken(plain, secret);
      const cipher2 = await encryptToken(plain, secret);

      expect(cipher1).toContain(".");
      expect(cipher1).not.toBe(cipher2);
      expect(await decryptToken(cipher1, secret)).toBe(plain);
      expect(await decryptToken(cipher2, secret)).toBe(plain);
    });

    it("密文缺少分隔符或分隔符在首位时抛出格式错误", async () => {
      await expect(decryptToken("invalid-payload", "secret")).rejects.toThrow(
        "Invalid ciphertext format",
      );
      await expect(decryptToken(".ciphertext", "secret")).rejects.toThrow(
        "Invalid ciphertext format",
      );
    });

    it("密钥不匹配时解密失败", async () => {
      const cipher = await encryptToken("my-token", "secret-a");
      await expect(decryptToken(cipher, "secret-b")).rejects.toThrow();
    });

    it("throws fail-closed error when ADMIN_SECRET is empty or whitespace-only", async () => {
      const validCipher = await encryptToken("my-token", "valid-secret");

      await Promise.all(
        ["", "   ", "\t\n"].map(async (badSecret) => {
          await expect(encryptToken("my-token", badSecret)).rejects.toThrow(
            "ADMIN_SECRET is required",
          );
          await expect(decryptToken(validCipher, badSecret)).rejects.toThrow(
            "ADMIN_SECRET is required",
          );
          await expect(signAdminSession("admin-tok", badSecret, 1_800_000_000_000)).rejects.toThrow(
            "ADMIN_SECRET is required",
          );
          await expect(
            signShareSession("my-demo", "share-tok", badSecret, 1_800_000_000_000),
          ).rejects.toThrow("ADMIN_SECRET is required");
        }),
      );
    });
  });

  describe("signAdminSession / verifyAdminSession", () => {
    const adminToken = "admin-token-v1";
    const adminSecret = "admin-secret-v1";
    const expiresAtMs = 1_800_000_000_000;

    it("在 expiresAtMs 之前校验通过，到达及超过 expiresAtMs 时拒绝", async () => {
      const session = await signAdminSession(adminToken, adminSecret, expiresAtMs);
      expect(session).toMatch(/^\d+\.[0-9a-f]{64}$/);

      expect(await verifyAdminSession(session, adminToken, adminSecret, expiresAtMs - 1)).toBe(
        true,
      );
      expect(await verifyAdminSession(session, adminToken, adminSecret, expiresAtMs)).toBe(false);
      expect(await verifyAdminSession(session, adminToken, adminSecret, expiresAtMs + 1)).toBe(
        false,
      );

      // 覆盖默认 nowMs = Date.now() 参数路径
      const futureSession = await signAdminSession(adminToken, adminSecret, Date.now() + 60_000);
      expect(await verifyAdminSession(futureSession, adminToken, adminSecret)).toBe(true);
    });

    it("篡改签名、篡改过期时间或格式非法时一律返回 false", async () => {
      const session = await signAdminSession(adminToken, adminSecret, expiresAtMs);
      const [, mac] = session.split(".");
      const tamperedMac = mac.slice(0, -1) + (mac.endsWith("0") ? "1" : "0");

      // 篡改 MAC 与大小写/截断 MAC
      expect(
        await verifyAdminSession(`${expiresAtMs}.${tamperedMac}`, adminToken, adminSecret, 0),
      ).toBe(false);
      expect(
        await verifyAdminSession(`${expiresAtMs}.${mac.slice(0, 63)}`, adminToken, adminSecret, 0),
      ).toBe(false);
      expect(
        await verifyAdminSession(`${expiresAtMs}.${mac.toUpperCase()}`, adminToken, adminSecret, 0),
      ).toBe(false);

      // 篡改时间戳（保持原 MAC）
      expect(
        await verifyAdminSession(`${expiresAtMs + 1}.${mac}`, adminToken, adminSecret, 0),
      ).toBe(false);

      // 缺少点号、前导点号、空字符串、空 MAC
      expect(await verifyAdminSession(`${expiresAtMs}${mac}`, adminToken, adminSecret, 0)).toBe(
        false,
      );
      expect(await verifyAdminSession(`.${mac}`, adminToken, adminSecret, 0)).toBe(false);
      expect(await verifyAdminSession("", adminToken, adminSecret, 0)).toBe(false);
      expect(await verifyAdminSession(`${expiresAtMs}.`, adminToken, adminSecret, 0)).toBe(false);

      // 非数字时间戳、负数、科学计数法、含空格、非安全整数
      expect(await verifyAdminSession(`abc.${mac}`, adminToken, adminSecret, 0)).toBe(false);
      expect(await verifyAdminSession(`-123.${mac}`, adminToken, adminSecret, 0)).toBe(false);
      expect(await verifyAdminSession(`1e15.${mac}`, adminToken, adminSecret, 0)).toBe(false);
      expect(await verifyAdminSession(` ${expiresAtMs}.${mac}`, adminToken, adminSecret, 0)).toBe(
        false,
      );
      expect(
        await verifyAdminSession(`999999999999999999999.${mac}`, adminToken, adminSecret, 0),
      ).toBe(false);
    });

    it("轮换 ADMIN_TOKEN 或 ADMIN_SECRET 后旧会话立即失效", async () => {
      const session = await signAdminSession(adminToken, adminSecret, expiresAtMs);

      expect(await verifyAdminSession(session, "admin-token-v2", adminSecret, 0)).toBe(false);
      expect(await verifyAdminSession(session, adminToken, "admin-secret-v2", 0)).toBe(false);
    });
  });

  describe("signShareSession / verifyShareSession", () => {
    const slug = "my-demo";
    const shareToken = "share-token-v1";
    const adminSecret = "admin-secret-v1";
    const expiresAtMs = 1_800_000_000_000;

    it("accepts valid signed share sessions before expiresAtMs and rejects expired sessions", async () => {
      const session = await signShareSession(slug, shareToken, adminSecret, expiresAtMs);
      expect(session).toMatch(/^\d+\.[0-9a-f]{64}$/);
      expect(session).not.toContain(shareToken);

      expect(
        await verifyShareSession(session, slug, shareToken, adminSecret, expiresAtMs - 1),
      ).toBe(true);
      expect(await verifyShareSession(session, slug, shareToken, adminSecret, expiresAtMs)).toBe(
        false,
      );
      expect(
        await verifyShareSession(session, slug, shareToken, adminSecret, expiresAtMs + 1),
      ).toBe(false);

      // Default nowMs = Date.now() code path
      const futureSession = await signShareSession(
        slug,
        shareToken,
        adminSecret,
        Date.now() + 60_000,
      );
      expect(await verifyShareSession(futureSession, slug, shareToken, adminSecret)).toBe(true);
    });

    it("rejects malformed formats, non-numeric or unsafe exp, and tampered signatures", async () => {
      const session = await signShareSession(slug, shareToken, adminSecret, expiresAtMs);
      const [, mac] = session.split(".");
      const tamperedMac = mac.slice(0, -1) + (mac.endsWith("0") ? "1" : "0");

      const invalidValues = [
        `${expiresAtMs}.${tamperedMac}`,
        `${expiresAtMs}.${mac.slice(0, 63)}`,
        `${expiresAtMs}.${mac.toUpperCase()}`,
        `${expiresAtMs + 1}.${mac}`,
        `${expiresAtMs}${mac}`,
        `.${mac}`,
        "",
        `${expiresAtMs}.`,
        `abc.${mac}`,
        `-123.${mac}`,
        `1e15.${mac}`,
        ` ${expiresAtMs}.${mac}`,
        `999999999999999999999.${mac}`,
        shareToken,
      ];

      await Promise.all(
        invalidValues.map(async (badValue) => {
          expect(await verifyShareSession(badValue, slug, shareToken, adminSecret, 0)).toBe(false);
        }),
      );
    });

    it("rejects sessions for wrong slug, rotated shareToken, or rotated adminSecret", async () => {
      const session = await signShareSession(slug, shareToken, adminSecret, expiresAtMs);

      expect(await verifyShareSession(session, "other-slug", shareToken, adminSecret, 0)).toBe(
        false,
      );
      expect(await verifyShareSession(session, slug, "share-token-v2", adminSecret, 0)).toBe(false);
      expect(await verifyShareSession(session, slug, shareToken, "admin-secret-v2", 0)).toBe(false);
    });
  });

  describe("CryptoKey cache reuse and eviction", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("reuses cached AES CryptoKey for repeated secrets and clears cache after exceeding 8 distinct secrets", async () => {
      const importKeySpy = vi.spyOn(crypto.subtle, "importKey");
      const firstSecret = "aes-cache-secret-0";

      const cipher1 = await encryptToken("payload-1", firstSecret);
      const plain1 = await decryptToken(cipher1, firstSecret);
      expect(plain1).toBe("payload-1");
      // Repeated encrypt + decrypt with the same secret imports the key only once
      expect(importKeySpy).toHaveBeenCalledTimes(1);

      // Fill cache with 9 more distinct secrets (> MAX_KEY_CACHE_SIZE = 8) to trigger eviction
      for (let i = 1; i <= 9; i += 1) {
        const s = `aes-cache-secret-${i}`;
        // eslint-disable-next-line no-await-in-loop -- sequential eviction order
        const c = await encryptToken(`val-${i}`, s);
        // eslint-disable-next-line no-await-in-loop -- sequential verification
        expect(await decryptToken(c, s)).toBe(`val-${i}`);
      }

      const callsAfterEviction = importKeySpy.mock.calls.length;
      // Original secret was evicted when cache cleared, so using it again re-imports the key
      expect(await decryptToken(cipher1, firstSecret)).toBe("payload-1");
      expect(importKeySpy.mock.calls.length).toBe(callsAfterEviction + 1);
    });

    it("reuses cached HMAC CryptoKey for repeated secrets and clears cache after exceeding 8 distinct secrets", async () => {
      const importKeySpy = vi.spyOn(crypto.subtle, "importKey");
      const firstSecret = "hmac-cache-secret-0";
      const exp = 1_800_000_000_000;

      const session = await signAdminSession("adm-tok", firstSecret, exp);
      expect(await verifyAdminSession(session, "adm-tok", firstSecret, exp - 1)).toBe(true);
      // Repeated sign + verify with the same secret imports the key only once
      expect(importKeySpy).toHaveBeenCalledTimes(1);

      // Fill cache with 9 more distinct secrets (> MAX_KEY_CACHE_SIZE = 8) to trigger eviction
      for (let i = 1; i <= 9; i += 1) {
        const s = `hmac-cache-secret-${i}`;
        // eslint-disable-next-line no-await-in-loop -- sequential eviction order
        const tok = await signShareSession("slug-x", "share-tok", s, exp);
        // eslint-disable-next-line no-await-in-loop -- sequential verification
        expect(await verifyShareSession(tok, "slug-x", "share-tok", s, exp - 1)).toBe(true);
      }

      const callsAfterEviction = importKeySpy.mock.calls.length;
      // Original secret was evicted when cache cleared, so verifying with it re-imports the key
      expect(await verifyAdminSession(session, "adm-tok", firstSecret, exp - 1)).toBe(true);
      expect(importKeySpy.mock.calls.length).toBe(callsAfterEviction + 1);
    });
  });
});
