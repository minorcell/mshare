import { describe, expect, it } from "vitest";
import type { KVStore } from "./env.ts";
import {
  isExpired,
  isIndexableShare,
  MAX_DESCRIPTION_LENGTH,
  normalizeDescription,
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
      expect(validateSlug("api")).toBe(false);
      expect(validateSlug("healthz")).toBe(false);
      expect(validateSlug("favicon.ico")).toBe(false);
      expect(validateSlug("robots.txt")).toBe(false);
    });

    it("rejects reserved root path llms.txt", () => {
      expect(validateSlug("llms.txt")).toBe(false);
    });
  });

  describe("normalizeDescription", () => {
    it("trims whitespace, collapses CR/LF/TAB sequences, and allows empty strings", () => {
      expect(normalizeDescription("")).toBe("");
      expect(normalizeDescription("   \t\r\n  ")).toBe("");
      expect(normalizeDescription("  Q4 growth\r\n\treport\n\nfor leadership  ")).toBe(
        "Q4 growth report for leadership",
      );
      expect(normalizeDescription("\tAlpha\rBeta\nGamma\t")).toBe("Alpha Beta Gamma");
    });

    it("accepts descriptions up to the exact 200-character boundary and rejects longer ones", () => {
      expect(MAX_DESCRIPTION_LENGTH).toBe(200);
      const exact = "a".repeat(200);
      expect(normalizeDescription(exact)).toBe(exact);
      expect(normalizeDescription(`  ${exact}\r\n`)).toBe(exact);

      const tooLong = "a".repeat(201);
      expect(() => normalizeDescription(tooLong)).toThrow(
        "Description must be at most 200 characters.",
      );
    });

    it("rejects non-string values", () => {
      for (const bad of [null, undefined, 123, true, {}, ["note"]]) {
        expect(() => normalizeDescription(bad)).toThrow("Description must be a string.");
      }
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
      expect(() => parseTtlToExpiresAt("7w", baseMs)).toThrow("Invalid TTL format");
      expect(() => parseTtlToExpiresAt("-1d", baseMs)).toThrow("Invalid TTL format");
      expect(() => parseTtlToExpiresAt("", baseMs)).toThrow("Invalid TTL format");
      expect(() => parseTtlToExpiresAt("0d", baseMs)).toThrow("TTL value must be greater than 0");
      expect(() => parseTtlToExpiresAt("00m", baseMs)).toThrow("TTL value must be greater than 0");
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

  describe("isIndexableShare", () => {
    it("returns true only when mode is public and indexable is strictly true", () => {
      expect(isIndexableShare({ mode: "public", indexable: true })).toBe(true);
      expect(isIndexableShare({ mode: "public", indexable: false })).toBe(false);
      expect(isIndexableShare({ mode: "public", indexable: undefined })).toBe(false);
      expect(isIndexableShare({ mode: "public" })).toBe(false);

      expect(isIndexableShare({ mode: "token", indexable: true })).toBe(false);
      expect(isIndexableShare({ mode: "token", indexable: false })).toBe(false);
      expect(isIndexableShare({ mode: "token", indexable: undefined })).toBe(false);

      expect(isIndexableShare({ mode: "password", indexable: true })).toBe(false);
      expect(isIndexableShare({ mode: "password", indexable: false })).toBe(false);
      expect(isIndexableShare({ mode: "password", indexable: undefined })).toBe(false);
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

    it("list 时自动跳过已被并发删除的空值键且忽略 visits:* 计数键", async () => {
      const valid = makeRecord({ slug: "valid" });
      const kv: KVStore = {
        async get(key) {
          return key === "share:valid" ? JSON.stringify(valid) : null;
        },
        async put() {},
        async delete() {},
        async list(options) {
          const all = [{ name: "share:valid" }, { name: "share:ghost" }, { name: "visits:valid" }];
          const prefix = options?.prefix ?? "";
          return { keys: all.filter((k) => k.name.startsWith(prefix)) };
        },
      };

      const store = new ShareStore(kv);
      expect(await store.list()).toEqual([valid]);
    });

    it("getVisits 与 incrementVisits 在独立 visits:<slug> 键上读写，绝不覆写 share:<slug>", async () => {
      const putKeys: string[] = [];
      const baseKv = createMemoryKV();
      const kv: KVStore = {
        get: (k) => baseKv.get(k),
        put: async (k, v) => {
          putKeys.push(k);
          await baseKv.put(k, v);
        },
        delete: (k) => baseKv.delete(k),
        list: (o) => baseKv.list(o),
      };
      const store = new ShareStore(kv);

      // 无独立计数键时默认回退到 0
      expect(await store.getVisits("fresh")).toBe(0);
      expect(await store.incrementVisits("fresh")).toBe(1);
      expect(await store.getVisits("fresh")).toBe(1);
      expect(await kv.get("visits:fresh")).toBe("1");
      expect(putKeys).toEqual(["visits:fresh"]);

      // 兼容旧 ShareRecord.visits：无 visits:<slug> 时回退到 fallback，首次递增从 fallback 起步
      const legacy = makeRecord({ slug: "legacy", visits: 42 });
      await store.put(legacy);
      putKeys.length = 0;

      expect(await store.getVisits("legacy", legacy.visits)).toBe(42);
      expect(await store.incrementVisits("legacy", legacy.visits)).toBe(43);
      expect(await store.getVisits("legacy", legacy.visits)).toBe(43);
      // 仅写入 visits:legacy，未覆写 share:legacy
      expect(putKeys).toEqual(["visits:legacy"]);
      expect((await store.get("legacy"))?.visits).toBe(42);

      // visits:<slug> 为合法 "0" 时优先使用独立键而非 fallback
      await kv.put("visits:zero", "0");
      expect(await store.getVisits("zero", 99)).toBe(0);
    });

    it("visits:<slug> 存在损坏或非法值时优雅回退到 fallback 且不抛异常", async () => {
      const corruptValues = [
        "NaN",
        "-1",
        "-999",
        "",
        "   ",
        "abc",
        "Infinity",
        "12abc",
        "3.7",
        "999999999999999999999",
      ];

      for (const raw of corruptValues) {
        const kv = createMemoryKV({ "visits:bad": raw });
        const store = new ShareStore(kv);

        // eslint-disable-next-line no-await-in-loop -- 逐个验证不同损坏值的回退与修复行为
        expect(await store.getVisits("bad", 7)).toBe(7);
        // eslint-disable-next-line no-await-in-loop -- 逐个验证默认 fallback=0 的行为
        expect(await store.getVisits("bad")).toBe(0);
        // eslint-disable-next-line no-await-in-loop -- 递增时从 fallback 正常修复计数器
        expect(await store.incrementVisits("bad", 7)).toBe(8);
        // eslint-disable-next-line no-await-in-loop -- 修复后可读到合法字符串
        expect(await kv.get("visits:bad")).toBe("8");
      }
    });

    it("delete 同时删除 share:<slug> 与 visits:<slug>，不残留孤立计数键", async () => {
      const kv = createMemoryKV();
      const store = new ShareStore(kv);
      await store.put(makeRecord({ slug: "doomed", visits: 3 }));
      await store.incrementVisits("doomed", 3);

      expect(await kv.get("share:doomed")).not.toBeNull();
      expect(await kv.get("visits:doomed")).toBe("4");

      await store.delete("doomed");

      expect(await kv.get("share:doomed")).toBeNull();
      expect(await kv.get("visits:doomed")).toBeNull();
      expect(await store.getVisits("doomed")).toBe(0);
    });

    it("passes { metadata: record } to kv.put on write", async () => {
      const putCalls: Array<{ key: string; value: string; options?: { metadata?: unknown } }> = [];
      const kv: KVStore = {
        async get() {
          return null;
        },
        async put(key, value, options) {
          putCalls.push({ key, value, options });
        },
        async delete() {},
        async list() {
          return { keys: [] };
        },
      };
      const store = new ShareStore(kv);
      const record = makeRecord({ slug: "meta-demo", updatedAt: "2026-03-01T00:00:00.000Z" });

      await store.put(record);

      expect(putCalls).toEqual([
        {
          key: "share:meta-demo",
          value: JSON.stringify(record),
          options: { metadata: record },
        },
      ]);
    });

    it("reads metadata-backed records in list() with zero kv.get calls", async () => {
      let getCalls = 0;
      const older = makeRecord({ slug: "older", updatedAt: "2026-01-01T00:00:00.000Z" });
      const newer = makeRecord({ slug: "newer", updatedAt: "2026-02-01T00:00:00.000Z" });
      const kv: KVStore = {
        async get() {
          getCalls += 1;
          return null;
        },
        async put() {},
        async delete() {},
        async list() {
          return {
            keys: [
              { name: "share:older", metadata: older },
              { name: "share:newer", metadata: newer },
            ],
            list_complete: true,
          };
        },
      };

      const store = new ShareStore(kv);
      const listed = await store.list();

      expect(listed).toEqual([newer, older]);
      expect(getCalls).toBe(0);
    });

    it("mixes metadata-backed keys and legacy/malformed-metadata keys in list(), falling back to kv.get only for non-metadata keys", async () => {
      const getKeys: string[] = [];
      const metaRec = makeRecord({ slug: "meta-rec", updatedAt: "2026-03-01T00:00:00.000Z" });
      const legacyRec = makeRecord({ slug: "legacy-rec", updatedAt: "2026-04-01T00:00:00.000Z" });
      const badMetaRec = makeRecord({
        slug: "bad-meta-rec",
        updatedAt: "2026-02-01T00:00:00.000Z",
      });

      const values: Record<string, string> = {
        "share:legacy-rec": JSON.stringify(legacyRec),
        "share:bad-meta-rec": JSON.stringify(badMetaRec),
      };

      const kv: KVStore = {
        async get(key) {
          getKeys.push(key);
          return values[key] ?? null;
        },
        async put() {},
        async delete() {},
        async list() {
          return {
            keys: [
              { name: "share:meta-rec", metadata: metaRec },
              { name: "share:legacy-rec" },
              { name: "share:bad-meta-rec", metadata: { slug: "bad-meta-rec" } },
            ],
            list_complete: true,
          };
        },
      };

      const store = new ShareStore(kv);
      const listed = await store.list();

      expect(listed).toEqual([legacyRec, metaRec, badMetaRec]);
      expect(getKeys).toEqual(["share:legacy-rec", "share:bad-meta-rec"]);
    });

    it("paginates across multiple kv.list() pages using cursor when list_complete is false", async () => {
      const listCalls: Array<{ prefix?: string; cursor?: string } | undefined> = [];
      const r1 = makeRecord({ slug: "s1", updatedAt: "2026-01-01T00:00:00.000Z" });
      const r2 = makeRecord({ slug: "s2", updatedAt: "2026-03-01T00:00:00.000Z" });
      const r3 = makeRecord({ slug: "s3", updatedAt: "2026-02-01T00:00:00.000Z" });

      const kv: KVStore = {
        async get() {
          return null;
        },
        async put() {},
        async delete() {},
        async list(options) {
          listCalls.push(options);
          if (!options?.cursor) {
            return {
              keys: [{ name: "share:s1", metadata: r1 }],
              list_complete: false,
              cursor: "cur-1",
            };
          }
          if (options.cursor === "cur-1") {
            return {
              keys: [{ name: "share:s2", metadata: r2 }],
              list_complete: false,
              cursor: "cur-2",
            };
          }
          return {
            keys: [{ name: "share:s3", metadata: r3 }],
            list_complete: true,
          };
        },
      };

      const store = new ShareStore(kv);
      const listed = await store.list();

      expect(listed).toEqual([r2, r3, r1]);
      expect(listCalls).toEqual([
        { prefix: "share:" },
        { prefix: "share:", cursor: "cur-1" },
        { prefix: "share:", cursor: "cur-2" },
      ]);
    });
  });
});
