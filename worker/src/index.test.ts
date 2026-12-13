import { describe, expect, it } from "vitest";
import { buildR2Key } from "./assets.ts";
import { DEFAULT_EXPIRED_GRACE_MS } from "./cleanup.ts";
import { encryptToken } from "./crypto.ts";
import type { Env, KVStore, R2BucketLike, R2ObjectLike } from "./env.ts";
import { cookieNameFor } from "./gate.ts";
import worker, { handleFetch, handleScheduled } from "./index.ts";
import { ShareStore } from "./share.ts";

const ADMIN_TOKEN = "admin-tok";
const ADMIN_SECRET = "admin-sec";
const ORIGIN = "https://share.example.com";
const NOW_MS = Date.parse("2026-06-01T00:00:00.000Z");

/** 构造内存 Worker Env */
function createTestEnv(): Env {
  const kvMap = new Map<string, string>();
  const r2Map = new Map<string, R2ObjectLike>();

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
    async list(options) {
      const prefix = options?.prefix ?? "";
      return {
        keys: Array.from(kvMap.keys())
          .filter((k) => k.startsWith(prefix))
          .map((name) => ({ name })),
      };
    },
  };

  const ASSETS_R2: R2BucketLike = {
    async get(key) {
      return r2Map.get(key) ?? null;
    },
    async put(key, value, options) {
      r2Map.set(key, {
        body: value as R2ObjectLike["body"],
        httpMetadata: options?.httpMetadata,
      });
    },
    async delete(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) r2Map.delete(k);
    },
    async list(options) {
      const prefix = options?.prefix ?? "";
      return {
        objects: Array.from(r2Map.keys())
          .filter((k) => k.startsWith(prefix))
          .map((key) => ({ key })),
        truncated: false,
      };
    },
  };

  return { SHARES_KV, ASSETS_R2, ADMIN_TOKEN, ADMIN_SECRET };
}

describe("worker index", () => {
  it("处理 /healthz、/robots.txt 与根路径管理 Portal", async () => {
    const env = createTestEnv();

    const health = await worker.fetch(new Request(`${ORIGIN}/healthz`), env);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: "ok" });

    const robots = await handleFetch(new Request(`${ORIGIN}/robots.txt`), env, NOW_MS);
    expect(robots.status).toBe(200);
    expect(await robots.text()).toBe("User-agent: *\nDisallow: /\n");

    const portal = await handleFetch(new Request(`${ORIGIN}/`), env, NOW_MS);
    expect(portal.status).toBe(200);
    expect(await portal.text()).toContain("mshare 分享管理");
    expect(portal.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
  });

  it("将 /api/* 路由转发至管理处理器", async () => {
    const env = createTestEnv();
    const res = await handleFetch(
      new Request(`${ORIGIN}/api/shares`, {
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      }),
      env,
      NOW_MS,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ items: [] });
  });

  it("缺少尾斜杠时 308 补齐并保留查询参数，不存在的 slug 返回 404", async () => {
    const env = createTestEnv();

    const redirect = await handleFetch(new Request(`${ORIGIN}/demo?token=abc`), env, NOW_MS);
    expect(redirect.status).toBe(308);
    expect(redirect.headers.get("Location")).toBe("/demo/?token=abc");

    const missing = await handleFetch(new Request(`${ORIGIN}/missing/`), env, NOW_MS);
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe("Not Found");

    // 绑定 MISS_RATE_LIMITER 后，超限的 404 扫描返回 429
    env.MISS_RATE_LIMITER = {
      async limit() {
        return { success: false };
      },
    };
    const throttled = await handleFetch(new Request(`${ORIGIN}/missing-2/`), env, NOW_MS);
    expect(throttled.status).toBe(429);
    expect(throttled.headers.get("Retry-After")).toBe("60");
    expect(await throttled.text()).toBe("Too Many Requests");
  });

  it("受控分享按门禁鉴权，仅在访问根入口或 index.html 时在独立键累加 visits 且绝不覆写 share:<slug>", async () => {
    const env = createTestEnv();
    const putKeys: string[] = [];
    const origPut = env.SHARES_KV.put.bind(env.SHARES_KV);
    env.SHARES_KV.put = async (key, value) => {
      putKeys.push(key);
      await origPut(key, value);
    };

    const store = new ShareStore(env.SHARES_KV);
    await store.put({
      slug: "demo",
      activeRev: "r_1",
      mode: "token",
      encryptedToken: await encryptToken("tok-ok", ADMIN_SECRET),
      expiresAt: null,
      enabled: true,
      spa: false,
      visits: 0,
      createdAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-06-01T00:00:00.000Z",
    });
    await env.ASSETS_R2.put(buildR2Key("demo", "r_1", "index.html"), "<h1>ok</h1>");
    await env.ASSETS_R2.put(buildR2Key("demo", "r_1", "app.js"), "console.log(1);");
    putKeys.length = 0;

    // 未认证被拦截，不触发任何 KV 写入
    const denied = await handleFetch(new Request(`${ORIGIN}/demo/`), env, NOW_MS);
    expect(denied.status).toBe(401);
    expect(putKeys).toEqual([]);
    expect(await store.getVisits("demo")).toBe(0);

    const cookieHeader = { Cookie: `${cookieNameFor("demo")}=tok-ok` };

    // 访问根路径 visits + 1（仅写 visits:demo，不碰 share:demo）
    const r1 = await handleFetch(
      new Request(`${ORIGIN}/demo/`, { headers: cookieHeader }),
      env,
      NOW_MS,
    );
    expect(r1.status).toBe(200);
    expect(await r1.text()).toBe("<h1>ok</h1>");
    expect(await store.getVisits("demo")).toBe(1);
    expect((await store.get("demo"))?.visits).toBe(0);
    expect(putKeys).toEqual(["visits:demo"]);

    // 访问 index.html visits + 1
    const r2 = await handleFetch(
      new Request(`${ORIGIN}/demo/index.html`, { headers: cookieHeader }),
      env,
      NOW_MS,
    );
    expect(r2.status).toBe(200);
    expect(await store.getVisits("demo")).toBe(2);
    expect((await store.get("demo"))?.visits).toBe(0);
    expect(putKeys).toEqual(["visits:demo", "visits:demo"]);

    // 访问子资源不增加 visits，也不触发任何 KV 写入
    const r3 = await handleFetch(
      new Request(`${ORIGIN}/demo/app.js`, { headers: cookieHeader }),
      env,
      NOW_MS,
    );
    expect(r3.status).toBe(200);
    expect(await r3.text()).toBe("console.log(1);");
    expect(await store.getVisits("demo")).toBe(2);
    expect(putKeys).toEqual(["visits:demo", "visits:demo"]);
  });

  it("KV 最终一致性竞态：revoke 后访客读到过期 enabled:true 快照时，读路径绝不覆写 share:<slug> 导致复活", async () => {
    const kvMap = new Map<string, string>();
    const r2Map = new Map<string, R2ObjectLike>();
    const putLog: string[] = [];
    let staleShareOverride: string | null = null;

    const SHARES_KV: KVStore = {
      async get(key) {
        if (key === "share:race-demo" && staleShareOverride !== null) {
          return staleShareOverride;
        }
        return kvMap.get(key) ?? null;
      },
      async put(key, value) {
        putLog.push(key);
        kvMap.set(key, value);
      },
      async delete(key) {
        kvMap.delete(key);
      },
      async list(options) {
        const prefix = options?.prefix ?? "";
        return {
          keys: Array.from(kvMap.keys())
            .filter((k) => k.startsWith(prefix))
            .map((name) => ({ name })),
        };
      },
    };

    const ASSETS_R2: R2BucketLike = {
      async get(key) {
        return r2Map.get(key) ?? null;
      },
      async put(key, value, options) {
        r2Map.set(key, {
          body: value as R2ObjectLike["body"],
          httpMetadata: options?.httpMetadata,
        });
      },
      async delete(keys) {
        const list = Array.isArray(keys) ? keys : [keys];
        for (const k of list) r2Map.delete(k);
      },
      async list(options) {
        const prefix = options?.prefix ?? "";
        return {
          objects: Array.from(r2Map.keys())
            .filter((k) => k.startsWith(prefix))
            .map((key) => ({ key })),
          truncated: false,
        };
      },
    };

    const env: Env = { SHARES_KV, ASSETS_R2, ADMIN_TOKEN, ADMIN_SECRET };
    const store = new ShareStore(env.SHARES_KV);

    await store.put({
      slug: "race-demo",
      activeRev: "r_1",
      mode: "token",
      encryptedToken: await encryptToken("tok-race", ADMIN_SECRET),
      expiresAt: null,
      enabled: true,
      spa: false,
      visits: 0,
      createdAt: "2026-06-01T00:00:00.000Z",
      updatedAt: "2026-06-01T00:00:00.000Z",
    });
    await env.ASSETS_R2.put(buildR2Key("race-demo", "r_1", "index.html"), "<h1>secret</h1>");

    // 捕获 revoke 前边缘节点缓存的旧快照（enabled: true）
    const staleBeforeRevoke = kvMap.get("share:race-demo")!;
    expect(JSON.parse(staleBeforeRevoke).enabled).toBe(true);

    // 管理员执行 revoke：将 share:race-demo 置为 enabled: false
    const revokeRes = await handleFetch(
      new Request(`${ORIGIN}/api/shares/race-demo/revoke`, {
        method: "POST",
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      }),
      env,
      NOW_MS + 1000,
    );
    expect(revokeRes.status).toBe(200);
    expect(JSON.parse(kvMap.get("share:race-demo")!).enabled).toBe(false);

    // 模拟访客命中尚未同步的边缘 POP，读到 revoke 前的 enabled: true 快照
    staleShareOverride = staleBeforeRevoke;
    putLog.length = 0;

    const cookieHeader = { Cookie: `${cookieNameFor("race-demo")}=tok-race` };
    const staleVisitRes = await handleFetch(
      new Request(`${ORIGIN}/race-demo/`, { headers: cookieHeader }),
      env,
      NOW_MS + 1500,
    );
    expect(staleVisitRes.status).toBe(200);

    // 关键断言：读路径只写了 visits:race-demo，绝对没有对 share:race-demo 调用 kv.put
    expect(putLog).toEqual(["visits:race-demo"]);
    expect(putLog).not.toContain("share:race-demo");

    // 权威存储中的 share:race-demo 仍为 enabled: false，绝不会被陈旧快照复活
    expect(JSON.parse(kvMap.get("share:race-demo")!).enabled).toBe(false);

    // KV 同步完成后，后续访客请求稳定返回 410 Gone 且不再递增计数
    staleShareOverride = null;
    putLog.length = 0;
    const afterSyncRes = await handleFetch(
      new Request(`${ORIGIN}/race-demo/`, { headers: cookieHeader }),
      env,
      NOW_MS + 2000,
    );
    expect(afterSyncRes.status).toBe(410);
    expect(putLog).toEqual([]);
    expect(await store.getVisits("race-demo")).toBe(1);
  });

  it("handleScheduled 与 default.scheduled 调用 sweepStaleAssets 清理过期分享与孤儿对象", async () => {
    const env = createTestEnv();
    const store = new ShareStore(env.SHARES_KV);

    await store.put({
      slug: "cron-exp",
      activeRev: "r_1",
      mode: "public",
      encryptedToken: "",
      expiresAt: new Date(NOW_MS - DEFAULT_EXPIRED_GRACE_MS - 1_000).toISOString(),
      enabled: true,
      spa: false,
      visits: 0,
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:00.000Z",
    });
    await env.SHARES_KV.put("visits:cron-exp", "3");
    await env.ASSETS_R2.put(buildR2Key("cron-exp", "r_1", "index.html"), "exp");
    await env.ASSETS_R2.put(buildR2Key("cron-orphan", "r_1", "stale.js"), "orphan");

    await store.put({
      slug: "cron-keep",
      activeRev: "r_1",
      mode: "public",
      encryptedToken: "",
      expiresAt: null,
      enabled: true,
      spa: false,
      visits: 0,
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:00.000Z",
    });
    await env.ASSETS_R2.put(buildR2Key("cron-keep", "r_1", "index.html"), "keep");

    await handleScheduled(env, NOW_MS);

    expect(await store.get("cron-exp")).toBeNull();
    expect(await env.SHARES_KV.get("visits:cron-exp")).toBeNull();
    expect(await env.ASSETS_R2.get(buildR2Key("cron-exp", "r_1", "index.html"))).toBeNull();
    expect(await env.ASSETS_R2.get(buildR2Key("cron-orphan", "r_1", "stale.js"))).toBeNull();
    expect(await env.ASSETS_R2.get(buildR2Key("cron-keep", "r_1", "index.html"))).not.toBeNull();

    // default.scheduled 走默认 nowMs = Date.now()，清理一个基于真实当前时间已超宽限期的分享
    const realNow = Date.now();
    await store.put({
      slug: "cron-default-exp",
      activeRev: "r_1",
      mode: "public",
      encryptedToken: "",
      expiresAt: new Date(realNow - DEFAULT_EXPIRED_GRACE_MS - 60_000).toISOString(),
      enabled: true,
      spa: false,
      visits: 0,
      createdAt: "2026-05-01T00:00:00.000Z",
      updatedAt: "2026-05-01T00:00:00.000Z",
    });
    await env.ASSETS_R2.put(buildR2Key("cron-default-exp", "r_1", "index.html"), "exp2");

    await worker.scheduled({}, env);

    expect(await store.get("cron-default-exp")).toBeNull();
    expect(await env.ASSETS_R2.get(buildR2Key("cron-default-exp", "r_1", "index.html"))).toBeNull();
    expect(await env.ASSETS_R2.get(buildR2Key("cron-keep", "r_1", "index.html"))).not.toBeNull();
  });
});
