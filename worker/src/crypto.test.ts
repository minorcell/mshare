import { describe, expect, it } from "vitest";
import { decryptToken, encryptToken, randomHex, timingSafeEqual } from "./crypto.ts";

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
      await expect(decryptToken("invalid-payload", "secret")).rejects.toThrow("密文格式无效");
      await expect(decryptToken(".ciphertext", "secret")).rejects.toThrow("密文格式无效");
    });

    it("密钥不匹配时解密失败", async () => {
      const cipher = await encryptToken("my-token", "secret-a");
      await expect(decryptToken(cipher, "secret-b")).rejects.toThrow();
    });
  });
});
