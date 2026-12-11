import { describe, expect, it } from "vitest";
import type { KVStore } from "./env.ts";
import {
  isExpired,
  parseTtlToExpiresAt,
  ShareStore,
  validateSlug,
  type ShareRecord,
} from "./share.ts";

/** 构造内存 KV 实现用于测试 */
function createMemoryKV(initial: Record<string, string> = {}): KVStore {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    async get(key) {
      return map.get(key) ?? null;
    },
    async put(key, value) {
      map.set(key, value);
    },
    async delete(key) {
      map.delete(key);
    },
    async list(options) {
      const prefix = options?.prefix ?? "";
      const keys = Array.from(map.keys())
        .filter((name) => name.startsWith(prefix))
        .map((name) => ({ name }));
      return { keys };
    },
  };
}

function makeRecord(overrides: Partial<ShareRecord> = {}): ShareRecord {
  return {
    slug: "demo",
    activeRev: "r_1",
    mode: "token",
    encryptedToken: "iv.ct",
    expiresAt: null,
    enabled: true,
    spa: false,
    visits: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("share", () => {
  describe("validateSlug", () => {
    it("允许合法的小写字母、数字与中间短横线", () => {
      expect(validateSlug("a")).toBe(true);
      expect(validateSlug("0")).toBe(true);
      expect(validateSlug("demo-2026")).toBe(true);
      expect(validateSlug("a".repeat(64))).toBe(true);
    });

    it("拒绝非法字符、超长、首尾短横线以及保留路径", () => {
      expect(validateSlug("")).toBe(false);
      expect(validateSlug("-demo")).toBe(false);
      expect(validateSlug("demo-")).toBe(false);
      expect(validateSlug("Demo")).toBe(false);
      expect(validateSlug("demo_1")).toBe(false);
      expect(validateSlug("a".repeat(65))).toBe(false);
      expect(validateSlug("_portal")).toBe(false);
      expect(validateSlug("_admin")).toBe(false);
      expect(validateSlug("healthz")).toBe(false);
      expect(validateSlug("favicon.ico")).toBe(false);
      expect(validateSlug("robots.txt")).toBe(false);
    });
  });

  describe("parseTtlToExpiresAt", () => {
    const baseMs = Date.parse("2026-01-01T00:00:00.000Z");

    it("支持 never 以及 m/h/d 单位解析", () => {
      expect(parseTtlToExpiresAt("never", baseMs)).toBeNull();
      expect(parseTtlToExpiresAt("30m", baseMs)).toBe("2026-01-01T00:30:00.000Z");
      expect(parseTtlToExpiresAt("12h", baseMs)).toBe("2026-01-01T12:00:00.000Z");
      expect(parseTtlToExpiresAt("7d", baseMs)).toBe("2026-01-08T00:00:00.000Z");
    });

    it("省略 nowMs 时默认基于当前时间计算", () => {
      const before = Date.now();
      const iso = parseTtlToExpiresAt("1m");
      const after = Date.now();

      expect(iso).not.toBeNull();
      const ts = Date.parse(iso!);
      expect(ts).toBeGreaterThanOrEqual(before + 60_000);
      expect(ts).toBeLessThanOrEqual(after + 60_000);
    });

    it("格式非法或数值不大于 0 时抛出异常", () => {
      expect(() => parseTtlToExpiresAt("7w", baseMs)).toThrow("无效的 TTL 格式");
      expect(() => parseTtlToExpiresAt("-1d", baseMs)).toThrow("无效的 TTL 格式");
      expect(() => parseTtlToExpiresAt("", baseMs)).toThrow("无效的 TTL 格式");
      expect(() => parseTtlToExpiresAt("0d", baseMs)).toThrow("TTL 数值必须大于 0");
      expect(() => parseTtlToExpiresAt("00m", baseMs)).toThrow("TTL 数值必须大于 0");
    });
  });

  describe("isExpired", () => {
    const now = Date.parse("2026-06-01T00:00:00.000Z");

    it("无过期时间或未到过期时间返回 false，到达或超过返回 true", () => {
      expect(isExpired({ expiresAt: null }, now)).toBe(false);
      expect(isExpired({ expiresAt: "2026-06-01T00:00:01.000Z" }, now)).toBe(false);
      expect(isExpired({ expiresAt: "2026-06-01T00:00:00.000Z" }, now)).toBe(true);
      expect(isExpired({ expiresAt: "2026-05-31T23:59:59.000Z" }, now)).toBe(true);
    });

    it("省略 nowMs 时使用当前时间判定", () => {
      expect(isExpired({ expiresAt: "2000-01-01T00:00:00.000Z" })).toBe(true);
      expect(isExpired({ expiresAt: "2999-01-01T00:00:00.000Z" })).toBe(false);
    });
  });

  describe("ShareStore", () => {
    it("支持写入、读取、删除与按 updatedAt 降序列表查询", async () => {
      const kv = createMemoryKV({ "other:key": "ignored" });
      const store = new ShareStore(kv);

      expect(await store.get("demo")).toBeNull();

      const older = makeRecord({ slug: "older", updatedAt: "2026-01-01T00:00:00.000Z" });
      const newer = makeRecord({ slug: "newer", updatedAt: "2026-02-01T00:00:00.000Z" });
      await store.put(older);
      await store.put(newer);

      expect(await store.get("older")).toEqual(older);
      expect((await store.list()).map((r) => r.slug)).toEqual(["newer", "older"]);

      await store.delete("older");
      expect(await store.get("older")).toBeNull();
      expect((await store.list()).map((r) => r.slug)).toEqual(["newer"]);
    });

    it("list 时自动跳过已被并发删除的空值键", async () => {
      const valid = makeRecord({ slug: "valid" });
      const kv: KVStore = {
        async get(key) {
          return key === "share:valid" ? JSON.stringify(valid) : null;
        },
        async put() {},
        async delete() {},
        async list() {
          return { keys: [{ name: "share:valid" }, { name: "share:ghost" }] };
        },
      };

      const store = new ShareStore(kv);
      expect(await store.list()).toEqual([valid]);
    });
  });
});
