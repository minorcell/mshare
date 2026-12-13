import { describe, expect, it } from "vitest";
import { buildR2Key } from "./assets.ts";
import { DEFAULT_EXPIRED_GRACE_MS, DEFAULT_ORPHAN_GRACE_MS, sweepStaleAssets } from "./cleanup.ts";
import type { Env, KVStore, R2BucketLike, R2ObjectLike } from "./env.ts";
import { type ShareRecord, ShareStore } from "./share.ts";

const NOW_MS = Date.parse("2026-06-15T00:00:00.000Z");

interface StoredR2Entry {
  obj: R2ObjectLike;
  uploaded?: Date;
}

/** 构造支持分页与上传时间戳的内存 Worker Env */
function createCleanupTestEnv(options: { pageSize?: number } = {}): {
  env: Env;
  kvMap: Map<string, string>;
  r2Map: Map<string, StoredR2Entry>;
  deleteCalls: string[][];
  putR2: (key: string, body: string, uploaded?: Date) => void;
} {
  const pageSize = options.pageSize ?? 100;
  const kvMap = new Map<string, string>();
  const r2Map = new Map<string, StoredR2Entry>();
  const deleteCalls: string[][] = [];

  const SHARES_KV: KVStore = {
    async get(key) {
      return kvMap.get(key) ?? null;
    },
    async put(key, value) {
      kvMap.set(key, value);
    },
    async delete(key) {
      kvMap.delete(key);
    },
    async list(listOptions) {
      const prefix = listOptions?.prefix ?? "";
      return {
        keys: Array.from(kvMap.keys())
          .filter((k) => k.startsWith(prefix))
          .map((name) => ({ name })),
      };
    },
  };

  const ASSETS_R2: R2BucketLike = {
    async get(key) {
      return r2Map.get(key)?.obj ?? null;
    },
    async put(key, value, putOptions) {
      r2Map.set(key, {
        obj: {
          body: value as R2ObjectLike["body"],
          httpMetadata: putOptions?.httpMetadata,
        },
        uploaded: new Date(NOW_MS),
      });
    },
    async delete(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      deleteCalls.push(list);
      for (const k of list) r2Map.delete(k);
    },
    async list(listOptions) {
      const prefix = listOptions?.prefix ?? "";
      const allKeys = Array.from(r2Map.keys())
        .filter((k) => k.startsWith(prefix) && (!listOptions?.cursor || k > listOptions.cursor))
        .toSorted();
      const slice = allKeys.slice(0, pageSize);
      const truncated = allKeys.length > pageSize;
      return {
        objects: slice.map((key) => ({ key, uploaded: r2Map.get(key)?.uploaded })),
        truncated,
        cursor: truncated ? slice[slice.length - 1] : undefined,
      };
    },
  };

  function putR2(key: string, body: string, uploaded?: Date): void {
    r2Map.set(key, {
      obj: { body: body as unknown as R2ObjectLike["body"] },
      uploaded,
    });
  }

  return {
    env: {
      SHARES_KV,
      ASSETS_R2,
      ADMIN_TOKEN: "admin-tok",
      ADMIN_SECRET: "admin-sec",
    },
    kvMap,
    r2Map,
    deleteCalls,
    putR2,
  };
}

function makeShare(overrides: Partial<ShareRecord> & { slug: string }): ShareRecord {
  return {
    activeRev: "r_1",
    mode: "token",
    encryptedToken: "iv.ct",
    expiresAt: null,
    enabled: true,
    spa: false,
    visits: 0,
    createdAt: "2026-05-01T00:00:00.000Z",
    updatedAt: "2026-05-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("cleanup / sweepStaleAssets", () => {
  it("清理超过过期宽限期的分享（含精确边界）：删除全部 R2 对象及 share:<slug> 与 visits:<slug>", async () => {
    const { env, kvMap, r2Map, putR2 } = createCleanupTestEnv();
    const store = new ShareStore(env.SHARES_KV);

    // 刚好到达宽限期边界：expiresAt + expiredGraceMs === nowMs -> 必须清理
    const exactBoundaryExpiresAt = new Date(NOW_MS - DEFAULT_EXPIRED_GRACE_MS).toISOString();
    // 远超宽限期：expiresAt + expiredGraceMs < nowMs -> 必须清理
    const longExpiredExpiresAt = new Date(
      NOW_MS - DEFAULT_EXPIRED_GRACE_MS - 3_600_000,
    ).toISOString();

    await store.put(
      makeShare({ slug: "exact-exp", activeRev: "r_2", expiresAt: exactBoundaryExpiresAt }),
    );
    await env.SHARES_KV.put("visits:exact-exp", "42");
    putR2(buildR2Key("exact-exp", "r_1", "old.js"), "old", new Date(NOW_MS));
    putR2(buildR2Key("exact-exp", "r_2", "index.html"), "idx", new Date(NOW_MS));

    await store.put(
      makeShare({ slug: "old-exp", activeRev: "r_1", expiresAt: longExpiredExpiresAt }),
    );
    await env.SHARES_KV.put("visits:old-exp", "7");
    putR2(buildR2Key("old-exp", "r_1", "index.html"), "idx", new Date(NOW_MS - 10_000));

    const summary = await sweepStaleAssets(env, { nowMs: NOW_MS });

    expect(summary).toEqual({
      deletedExpiredShares: 2,
      deletedExpiredObjects: 3,
      deletedOrphanObjects: 0,
    });

    expect(kvMap.has("share:exact-exp")).toBe(false);
    expect(kvMap.has("visits:exact-exp")).toBe(false);
    expect(kvMap.has("share:old-exp")).toBe(false);
    expect(kvMap.has("visits:old-exp")).toBe(false);
    expect(r2Map.size).toBe(0);
  });

  it("已过期但仍在宽限期内的分享（expiresAt + expiredGraceMs > nowMs）：保留 KV 与当前版本，仅清理超期旧版本", async () => {
    const { env, kvMap, r2Map, putR2 } = createCleanupTestEnv();
    const store = new ShareStore(env.SHARES_KV);

    // 距离宽限期结束还差 1ms -> 必须保留
    const withinGraceExpiresAt = new Date(NOW_MS - DEFAULT_EXPIRED_GRACE_MS + 1).toISOString();
    await store.put(
      makeShare({ slug: "grace", activeRev: "r_2", expiresAt: withinGraceExpiresAt }),
    );
    await env.SHARES_KV.put("visits:grace", "9");

    const oldTime = new Date(NOW_MS - DEFAULT_ORPHAN_GRACE_MS - 1000);
    putR2(buildR2Key("grace", "r_2", "index.html"), "active", oldTime);
    putR2(buildR2Key("grace", "r_1", "old.html"), "superseded", oldTime);

    const summary = await sweepStaleAssets(env, { nowMs: NOW_MS });

    expect(summary).toEqual({
      deletedExpiredShares: 0,
      deletedExpiredObjects: 0,
      deletedOrphanObjects: 1,
    });
    expect(kvMap.has("share:grace")).toBe(true);
    expect(kvMap.has("visits:grace")).toBe(true);
    expect(r2Map.has(buildR2Key("grace", "r_2", "index.html"))).toBe(true);
    expect(r2Map.has(buildR2Key("grace", "r_1", "old.html"))).toBe(false);
  });

  it("永久有效与未过期分享保留当前版本，清理超过 orphanGraceMs 或缺少 uploaded 的旧版本与无主孤儿", async () => {
    const { env, r2Map, putR2 } = createCleanupTestEnv();
    const store = new ShareStore(env.SHARES_KV);

    await store.put(makeShare({ slug: "forever", activeRev: "r_2", expiresAt: null }));
    await store.put(
      makeShare({
        slug: "active",
        activeRev: "r_3",
        expiresAt: new Date(NOW_MS + 86_400_000).toISOString(),
      }),
    );

    const ancient = new Date(NOW_MS - DEFAULT_ORPHAN_GRACE_MS * 10);
    // 当前版本即使非常陈旧或无 uploaded 也绝不删除
    putR2(buildR2Key("forever", "r_2", "index.html"), "keep-1", ancient);
    putR2(buildR2Key("active", "r_3", "index.html"), "keep-2", undefined);

    // 历史旧版本：超期与无 uploaded 均应删除
    putR2(buildR2Key("forever", "r_1", "index.html"), "del-old", ancient);
    putR2(buildR2Key("active", "r_2", "app.js"), "del-no-ts", undefined);

    // 无对应 KV 记录的孤儿对象：超期与无 uploaded 均应删除
    putR2(buildR2Key("ghost", "r_1", "index.html"), "del-ghost-old", ancient);
    putR2(buildR2Key("ghost", "r_2", "bundle.js"), "del-ghost-no-ts", undefined);

    const summary = await sweepStaleAssets(env, { nowMs: NOW_MS });

    expect(summary).toEqual({
      deletedExpiredShares: 0,
      deletedExpiredObjects: 0,
      deletedOrphanObjects: 4,
    });
    expect(Array.from(r2Map.keys()).toSorted()).toEqual([
      buildR2Key("active", "r_3", "index.html"),
      buildR2Key("forever", "r_2", "index.html"),
    ]);
  });

  it("严格保护上传窗口内的在途孤儿/新版本（nowMs - uploaded < orphanGraceMs），精确边界（===）执行清理", async () => {
    const { env, r2Map, putR2 } = createCleanupTestEnv();
    const store = new ShareStore(env.SHARES_KV);
    await store.put(makeShare({ slug: "deploy", activeRev: "r_1", expiresAt: null }));

    const graceMs = 60_000;
    // 在途新版本：距窗口边界还差 1ms -> 严格保留
    putR2(buildR2Key("deploy", "r_in_flight", "a.js"), "keep-1", new Date(NOW_MS - graceMs + 1));
    // 时钟偏移（uploaded 晚于 nowMs）-> 严格保留
    putR2(buildR2Key("deploy", "r_future", "b.js"), "keep-2", new Date(NOW_MS + 5_000));
    // 精确边界：nowMs - uploaded === orphanGraceMs -> 删除
    putR2(buildR2Key("deploy", "r_exact", "c.js"), "del-exact", new Date(NOW_MS - graceMs));
    // 超出边界 1ms -> 删除
    putR2(buildR2Key("deploy", "r_stale", "d.js"), "del-stale", new Date(NOW_MS - graceMs - 1));

    const summary = await sweepStaleAssets(env, { nowMs: NOW_MS, orphanGraceMs: graceMs });

    expect(summary).toEqual({
      deletedExpiredShares: 0,
      deletedExpiredObjects: 0,
      deletedOrphanObjects: 2,
    });
    expect(Array.from(r2Map.keys()).toSorted()).toEqual([
      buildR2Key("deploy", "r_future", "b.js"),
      buildR2Key("deploy", "r_in_flight", "a.js"),
    ]);
  });

  it("跨多页 R2 列举（truncated + cursor），包含 toDelete 为空的页时不调用无意义 delete", async () => {
    const { env, r2Map, deleteCalls, putR2 } = createCleanupTestEnv({ pageSize: 2 });
    const store = new ShareStore(env.SHARES_KV);
    await store.put(makeShare({ slug: "b-keep", activeRev: "r_1", expiresAt: null }));

    const stale = new Date(NOW_MS - DEFAULT_ORPHAN_GRACE_MS - 1_000);
    const fresh = new Date(NOW_MS - 1_000);

    // 字典序分页（每页 2 条）：
    // Page 1: a-del/r_1/1.js (删), a-del/r_1/2.js (删) -> delete 2
    // Page 2: b-keep/r_1/1.js (保留), b-keep/r_2/fresh.js (在途保留) -> toDelete 为空，不调用 delete
    // Page 3: c-del/r_1/3.js (删) -> delete 1
    putR2(buildR2Key("a-del", "r_1", "1.js"), "1", stale);
    putR2(buildR2Key("a-del", "r_1", "2.js"), "2", stale);
    putR2(buildR2Key("b-keep", "r_1", "1.js"), "keep-active", stale);
    putR2(buildR2Key("b-keep", "r_2", "fresh.js"), "keep-fresh", fresh);
    putR2(buildR2Key("c-del", "r_1", "3.js"), "3", stale);

    const summary = await sweepStaleAssets(env, { nowMs: NOW_MS });

    expect(summary).toEqual({
      deletedExpiredShares: 0,
      deletedExpiredObjects: 0,
      deletedOrphanObjects: 3,
    });
    // 仅在第 1 页和第 3 页触发 delete，第 2 页 toDelete.length === 0 跳过 delete
    expect(deleteCalls).toEqual([
      [buildR2Key("a-del", "r_1", "1.js"), buildR2Key("a-del", "r_1", "2.js")],
      [buildR2Key("c-del", "r_1", "3.js")],
    ]);
    expect(Array.from(r2Map.keys()).toSorted()).toEqual([
      buildR2Key("b-keep", "r_1", "1.js"),
      buildR2Key("b-keep", "r_2", "fresh.js"),
    ]);
  });

  it("畸形或非 releases 前缀的 R2 键会被安全忽略且永不误删", async () => {
    const { env, r2Map, putR2 } = createCleanupTestEnv();
    const stale = new Date(NOW_MS - DEFAULT_ORPHAN_GRACE_MS - 10_000);

    const malformedKeys = [
      "other/file.txt",
      "releases/noslash",
      "releases/slug/onlyrev",
      "releases//rev/file",
      "releases/slug//file",
    ];
    for (const key of malformedKeys) {
      putR2(key, "keep", stale);
    }
    const validStaleKey = buildR2Key("orphan", "r_1", "index.html");
    putR2(validStaleKey, "delete-me", stale);

    // 模拟 R2 list 返回了非 releases/ 前缀键（例如后端异常或前缀边界情况）以覆盖 parseReleaseKey 防御分支
    env.ASSETS_R2.list = async () => ({
      objects: Array.from(r2Map.entries()).map(([key, entry]) => ({
        key,
        uploaded: entry.uploaded,
      })),
      truncated: false,
    });

    const summary = await sweepStaleAssets(env, { nowMs: NOW_MS });

    expect(summary).toEqual({
      deletedExpiredShares: 0,
      deletedExpiredObjects: 0,
      deletedOrphanObjects: 1,
    });
    expect(r2Map.has(validStaleKey)).toBe(false);
    for (const key of malformedKeys) {
      expect(r2Map.has(key)).toBe(true);
    }
  });

  it("省略 options 时使用默认当前时间与默认宽限期", async () => {
    const { env, kvMap, r2Map, putR2 } = createCleanupTestEnv();
    const store = new ShareStore(env.SHARES_KV);
    const now = Date.now();

    await store.put(
      makeShare({
        slug: "expired-default",
        activeRev: "r_1",
        expiresAt: new Date(now - DEFAULT_EXPIRED_GRACE_MS - 60_000).toISOString(),
      }),
    );
    putR2(buildR2Key("expired-default", "r_1", "index.html"), "exp", new Date(now));

    putR2(
      buildR2Key("orphan-old", "r_1", "a.js"),
      "old",
      new Date(now - DEFAULT_ORPHAN_GRACE_MS - 60_000),
    );
    putR2(buildR2Key("orphan-new", "r_1", "b.js"), "new", new Date(now - 60_000));

    const summary = await sweepStaleAssets(env);

    expect(summary).toEqual({
      deletedExpiredShares: 1,
      deletedExpiredObjects: 1,
      deletedOrphanObjects: 1,
    });
    expect(kvMap.has("share:expired-default")).toBe(false);
    expect(Array.from(r2Map.keys())).toEqual([buildR2Key("orphan-new", "r_1", "b.js")]);
  });
});
