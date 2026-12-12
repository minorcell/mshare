import { describe, expect, it } from "vitest";
import { buildR2Key } from "./assets.ts";
import { encryptToken } from "./crypto.ts";
import type { Env, KVStore, R2BucketLike, R2ObjectLike } from "./env.ts";
import { cookieNameFor } from "./gate.ts";
import worker, { handleFetch } from "./index.ts";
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

  it("受控分享按门禁鉴权，仅在访问根入口或 index.html 时累加 visits", async () => {
    const env = createTestEnv();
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

    // 未认证被拦截
    const denied = await handleFetch(new Request(`${ORIGIN}/demo/`), env, NOW_MS);
    expect(denied.status).toBe(401);

    const cookieHeader = { Cookie: `${cookieNameFor("demo")}=tok-ok` };

    // 访问根路径 visits + 1
    const r1 = await handleFetch(
      new Request(`${ORIGIN}/demo/`, { headers: cookieHeader }),
      env,
      NOW_MS,
    );
    expect(r1.status).toBe(200);
    expect(await r1.text()).toBe("<h1>ok</h1>");
    expect((await store.get("demo"))?.visits).toBe(1);

    // 访问 index.html visits + 1
    const r2 = await handleFetch(
      new Request(`${ORIGIN}/demo/index.html`, { headers: cookieHeader }),
      env,
      NOW_MS,
    );
    expect(r2.status).toBe(200);
    expect((await store.get("demo"))?.visits).toBe(2);

    // 访问子资源不增加 visits
    const r3 = await handleFetch(
      new Request(`${ORIGIN}/demo/app.js`, { headers: cookieHeader }),
      env,
      NOW_MS,
    );
    expect(r3.status).toBe(200);
    expect(await r3.text()).toBe("console.log(1);");
    expect((await store.get("demo"))?.visits).toBe(2);
  });
});
