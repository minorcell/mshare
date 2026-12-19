import { describe, expect, it, vi } from "vitest";
import { buildR2Key } from "./assets.ts";
import { DEFAULT_EXPIRED_GRACE_MS } from "./cleanup.ts";
import { encryptToken, signShareSession } from "./crypto.ts";
import type { Env, KVStore, R2BucketLike, R2ObjectLike } from "./env.ts";
import { cookieNameFor } from "./gate.ts";
import worker, { handleFetch, handleScheduled } from "./index.ts";
import { ShareStore } from "./share.ts";
import { WORKER_VERSION } from "./version.ts";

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

async function seedPublicShare(env: Env, slug = "demo"): Promise<ShareStore> {
  const store = new ShareStore(env.SHARES_KV);
  await store.put({
    slug,
    activeRev: "r_1",
    mode: "public",
    encryptedToken: "",
    expiresAt: null,
    enabled: true,
    spa: false,
    visits: 0,
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
  });
  await env.ASSETS_R2.put(buildR2Key(slug, "r_1", "index.html"), "<h1>public-demo</h1>");
  return store;
}

function assertNotFoundWithSecurityHeaders(res: Response, body: string): void {
  expect(res.status).toBe(404);
  expect(body).toBe("Not Found");
  expect(res.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
  expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
  expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(res.headers.get("Strict-Transport-Security")).toBe("max-age=31536000; includeSubDomains");
  expect(res.headers.get("Set-Cookie")).toBeNull();
  expect(res.headers.get("Location")).toBeNull();
}

const OFFICIAL_LOGO_URL = "https://raw.githubusercontent.com/minorcell/mshare/main/assets/logo.png";

function assertGatewayPageWithSecurityHeaders(res: Response, body: string): void {
  expect(res.status).toBe(200);
  expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
  expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
  expect(res.headers.get("X-Frame-Options")).toBe("DENY");
  expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(res.headers.get("Strict-Transport-Security")).toBe("max-age=31536000; includeSubDomains");
  expect(res.headers.get("Set-Cookie")).toBeNull();
  expect(res.headers.get("Location")).toBeNull();
  expect(body).toContain("mshare gateway");
  expect(body).toContain("Powered by");
  expect(body).toContain("https://github.com/minorcell/mshare");
  expect(body).toContain(OFFICIAL_LOGO_URL);
  expect(body).not.toContain("loginForm");
  expect(body).not.toContain("/api/auth/login");
}

describe("worker index", () => {
  it("处理 /healthz、/robots.txt 与根路径管理 Portal", async () => {
    const env = createTestEnv();

    const health = await worker.fetch(new Request(`${ORIGIN}/healthz`), env);
    expect(health.status).toBe(200);
    const healthBody = (await health.json()) as Record<string, unknown>;
    expect(healthBody).toEqual({ status: "ok" });
    expect(healthBody).not.toHaveProperty("workerVersion");

    const robots = await handleFetch(new Request(`${ORIGIN}/robots.txt`), env, NOW_MS);
    expect(robots.status).toBe(200);
    expect(await robots.text()).toBe("User-agent: *\nDisallow: /\n");

    const portal = await handleFetch(new Request(`${ORIGIN}/`), env, NOW_MS);
    expect(portal.status).toBe(200);
    expect(await portal.text()).toContain("mshare — Admin Portal");
    expect(portal.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
  });

  it("将 /api/* 路由转发至管理处理器", async () => {
    const env = createTestEnv();
    const unauthMeta = await handleFetch(new Request(`${ORIGIN}/api/meta`), env, NOW_MS);
    expect(unauthMeta.status).toBe(401);

    const res = await handleFetch(
      new Request(`${ORIGIN}/api/shares`, {
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
      }),
      env,
      NOW_MS,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      items: [],
      workerVersion: WORKER_VERSION,
      updateCheckDisabled: false,
    });
  });

  it("serves /_portal/* static assets in single-domain mode and returns 404 for unknown portal paths", async () => {
    const env = createTestEnv();

    const assetChecks = [
      { path: "/_portal/styles.css", contentType: "text/css; charset=utf-8" },
      { path: "/_portal/api.js", contentType: "application/javascript; charset=utf-8" },
      { path: "/_portal/app.js", contentType: "application/javascript; charset=utf-8" },
    ];

    for (const check of assetChecks) {
      // eslint-disable-next-line no-await-in-loop -- Sequential check of 3 static portal assets
      const res = await handleFetch(new Request(`${ORIGIN}${check.path}`), env, NOW_MS);
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe(check.contentType);
      expect(res.headers.get("X-Frame-Options")).toBe("DENY");
      expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
      expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    }

    const missing = await handleFetch(new Request(`${ORIGIN}/_portal/nonexistent`), env, NOW_MS);
    assertNotFoundWithSecurityHeaders(missing, await missing.text());
  });

  it("normalizes bare /<slug> with 308 (no query) or 302 (with query) plus security headers, and returns 404 for missing slugs", async () => {
    const env = createTestEnv();

    const bareRedirect = await handleFetch(new Request(`${ORIGIN}/demo`), env, NOW_MS);
    expect(bareRedirect.status).toBe(308);
    expect(bareRedirect.headers.get("Location")).toBe("/demo/");
    expect(bareRedirect.headers.get("Cache-Control")).toBe("private, no-store");
    expect(bareRedirect.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(bareRedirect.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(bareRedirect.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(bareRedirect.headers.get("Strict-Transport-Security")).toBe(
      "max-age=31536000; includeSubDomains",
    );

    const redirectWithQuery = await handleFetch(
      new Request(`${ORIGIN}/demo?token=abc`),
      env,
      NOW_MS,
    );
    expect(redirectWithQuery.status).toBe(302);
    expect(redirectWithQuery.headers.get("Location")).toBe("/demo/?token=abc");
    expect(redirectWithQuery.headers.get("Cache-Control")).toBe("private, no-store");
    expect(redirectWithQuery.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(redirectWithQuery.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(redirectWithQuery.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(redirectWithQuery.headers.get("Strict-Transport-Security")).toBe(
      "max-age=31536000; includeSubDomains",
    );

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

    const signedDemoSession = await signShareSession(
      "demo",
      "tok-ok",
      ADMIN_SECRET,
      NOW_MS + 60_000,
    );
    const cookieHeader = { Cookie: `${cookieNameFor("demo")}=${signedDemoSession}` };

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

    const signedRaceSession = await signShareSession(
      "race-demo",
      "tok-race",
      ADMIN_SECRET,
      NOW_MS + 60_000,
    );
    const cookieHeader = { Cookie: `${cookieNameFor("race-demo")}=${signedRaceSession}` };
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

  it("still serves the page if the visit count fails", async () => {
    const env = createTestEnv();
    await seedPublicShare(env);
    const put = env.SHARES_KV.put;
    env.SHARES_KV.put = async (key, value) => {
      if (key.startsWith("visits:")) throw new Error("429 Too Many Requests");
      await put(key, value);
    };
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    try {
      const res = await handleFetch(new Request(`${ORIGIN}/demo/`), env, NOW_MS);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("<h1>public-demo</h1>");
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("does not wait for the visit count before responding", async () => {
    const env = createTestEnv();
    const store = await seedPublicShare(env);
    const put = env.SHARES_KV.put;
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => {
      release = resolve;
    });
    env.SHARES_KV.put = async (key, value) => {
      await blocked;
      await put(key, value);
    };
    const pending: Promise<unknown>[] = [];

    const res = await worker.fetch(new Request(`${ORIGIN}/demo/`), env, {
      waitUntil: (p) => {
        pending.push(p);
      },
    });
    expect(res.status).toBe(200);
    expect(pending).toHaveLength(1);
    expect(await store.getVisits("demo")).toBe(0);

    release();
    await Promise.all(pending);
    expect(await store.getVisits("demo")).toBe(1);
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

  describe("ADMIN_HOST origin isolation", () => {
    const ADMIN_ORIGIN = "https://admin.share.example.com";

    it("isolates admin portal/API to ADMIN_HOST (normalizing case/whitespace) and blocks admin routes on share origin", async () => {
      const env = createTestEnv();
      env.ADMIN_HOST = "  Admin.Share.Example.com  ";
      env.SHARE_ORIGIN = ORIGIN;
      const store = await seedPublicShare(env, "demo");

      // Obtain a valid admin session cookie from the real admin host first
      const adminLogin = await handleFetch(
        new Request(`${ADMIN_ORIGIN}/api/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: ADMIN_ORIGIN,
            "Sec-Fetch-Site": "same-origin",
          },
          body: JSON.stringify({ token: ADMIN_TOKEN }),
        }),
        env,
        NOW_MS,
      );
      expect(adminLogin.status).toBe(200);
      const sessionCookie = (adminLogin.headers.get("Set-Cookie") ?? "").split(";")[0];
      expect(sessionCookie).toMatch(/^mshare_admin_session=/);

      // Share origin: / returns minimal gateway landing page and never leaks Admin Portal
      const shareRoot = await handleFetch(new Request(`${ORIGIN}/`), env, NOW_MS);
      const shareRootBody = await shareRoot.text();
      assertGatewayPageWithSecurityHeaders(shareRoot, shareRootBody);

      // Share origin: /api/shares with valid Bearer token must still return 404
      const shareApiBearer = await handleFetch(
        new Request(`${ORIGIN}/api/shares`, {
          headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
        }),
        env,
        NOW_MS,
      );
      assertNotFoundWithSecurityHeaders(shareApiBearer, await shareApiBearer.text());

      // Share origin: /api/shares with valid mshare_admin_session cookie must still return 404
      const shareApiCookie = await handleFetch(
        new Request(`${ORIGIN}/api/shares`, {
          headers: { Cookie: sessionCookie },
        }),
        env,
        NOW_MS,
      );
      assertNotFoundWithSecurityHeaders(shareApiCookie, await shareApiCookie.text());

      // Share origin: /api/auth/login with valid credentials must return 404 and never set a cookie
      const shareLogin = await handleFetch(
        new Request(`${ORIGIN}/api/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: ORIGIN,
            "Sec-Fetch-Site": "same-origin",
          },
          body: JSON.stringify({ token: ADMIN_TOKEN }),
        }),
        env,
        NOW_MS,
      );
      assertNotFoundWithSecurityHeaders(shareLogin, await shareLogin.text());

      // Share origin: share routes, /healthz, and /robots.txt continue to work normally
      const shareRedirect = await handleFetch(
        new Request(`${ORIGIN}/demo?token=keep`),
        env,
        NOW_MS,
      );
      expect(shareRedirect.status).toBe(302);
      expect(shareRedirect.headers.get("Location")).toBe("/demo/?token=keep");
      expect(shareRedirect.headers.get("Cache-Control")).toBe("private, no-store");
      expect(shareRedirect.headers.get("Referrer-Policy")).toBe("no-referrer");

      const sharePage = await handleFetch(new Request(`${ORIGIN}/demo/`), env, NOW_MS);
      expect(sharePage.status).toBe(200);
      expect(await sharePage.text()).toBe("<h1>public-demo</h1>");
      expect(await store.getVisits("demo")).toBe(1);

      const shareHealth = await handleFetch(new Request(`${ORIGIN}/healthz`), env, NOW_MS);
      expect(shareHealth.status).toBe(200);
      expect(await shareHealth.json()).toEqual({ status: "ok" });

      const shareRobots = await handleFetch(new Request(`${ORIGIN}/robots.txt`), env, NOW_MS);
      expect(shareRobots.status).toBe(200);
      expect(await shareRobots.text()).toBe("User-agent: *\nDisallow: /\n");
    });

    it("serves portal/API on ADMIN_HOST and blocks all share routes (no 308 redirect, no content leak)", async () => {
      const env = createTestEnv();
      env.ADMIN_HOST = "  Admin.Share.Example.com  ";
      env.SHARE_ORIGIN = ORIGIN;
      const store = await seedPublicShare(env, "demo");

      // Admin origin: / serves Admin Portal
      const portalRes = await handleFetch(new Request(`${ADMIN_ORIGIN}/`), env, NOW_MS);
      expect(portalRes.status).toBe(200);
      const portalBody = await portalRes.text();
      expect(portalBody).toContain("mshare — Admin Portal");
      expect(portalBody).toContain("loginForm");
      expect(portalBody).toContain(OFFICIAL_LOGO_URL);
      expect(portalBody).not.toContain('<div class="brand-mark">m</div>');

      // Admin origin: /api/auth/login and /api/shares work normally
      const loginRes = await handleFetch(
        new Request(`${ADMIN_ORIGIN}/api/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: ADMIN_ORIGIN,
            "Sec-Fetch-Site": "same-origin",
          },
          body: JSON.stringify({ token: ADMIN_TOKEN }),
        }),
        env,
        NOW_MS,
      );
      expect(loginRes.status).toBe(200);
      const sessionCookie = (loginRes.headers.get("Set-Cookie") ?? "").split(";")[0];

      const listRes = await handleFetch(
        new Request(`${ADMIN_ORIGIN}/api/shares`, {
          headers: { Cookie: sessionCookie },
        }),
        env,
        NOW_MS,
      );
      expect(listRes.status).toBe(200);
      const listBody = (await listRes.json()) as {
        items: Array<{ slug: string; shareUrl: string }>;
      };
      expect(listBody.items).toHaveLength(1);
      expect(listBody.items[0].shareUrl).toBe(`${ORIGIN}/demo/`);

      // Admin origin: /healthz and /robots.txt return 200
      const healthRes = await handleFetch(new Request(`${ADMIN_ORIGIN}/healthz`), env, NOW_MS);
      expect(healthRes.status).toBe(200);
      expect(await healthRes.json()).toEqual({ status: "ok" });

      const robotsRes = await handleFetch(new Request(`${ADMIN_ORIGIN}/robots.txt`), env, NOW_MS);
      expect(robotsRes.status).toBe(200);
      expect(await robotsRes.text()).toBe("User-agent: *\nDisallow: /\n");

      // Admin origin: /demo (without trailing slash) returns 404, never 308 redirect
      const adminShareNoSlash = await handleFetch(new Request(`${ADMIN_ORIGIN}/demo`), env, NOW_MS);
      assertNotFoundWithSecurityHeaders(adminShareNoSlash, await adminShareNoSlash.text());

      // Admin origin: /demo/ and /demo/index.html return 404 even for an existing public share, and never increment visits
      const adminShareRoot = await handleFetch(new Request(`${ADMIN_ORIGIN}/demo/`), env, NOW_MS);
      assertNotFoundWithSecurityHeaders(adminShareRoot, await adminShareRoot.text());

      const adminShareFile = await handleFetch(
        new Request(`${ADMIN_ORIGIN}/demo/index.html`),
        env,
        NOW_MS,
      );
      assertNotFoundWithSecurityHeaders(adminShareFile, await adminShareFile.text());
      expect(await store.getVisits("demo")).toBe(0);

      // Admin origin: cross-origin CSRF mutation from share origin is rejected with 403
      const crossOriginMutation = await handleFetch(
        new Request(`${ADMIN_ORIGIN}/api/shares/demo/revoke`, {
          method: "POST",
          headers: {
            Cookie: sessionCookie,
            Origin: ORIGIN,
            "Sec-Fetch-Site": "same-site",
          },
        }),
        env,
        NOW_MS,
      );
      expect(crossOriginMutation.status).toBe(403);
    });

    it("rejects lookalike, prefix, suffix, and subdomain hostnames as non-admin hosts", async () => {
      const env = createTestEnv();
      env.ADMIN_HOST = "admin.share.example.com";
      await seedPublicShare(env, "demo");

      const lookalikeOrigins = [
        "https://evil-admin.share.example.com",
        "https://admin.share.example.com.evil.com",
        "https://sub.admin.share.example.com",
        "https://admin.share.example.co",
      ];

      await Promise.all(
        lookalikeOrigins.map(async (badOrigin) => {
          const rootRes = await handleFetch(new Request(`${badOrigin}/`), env, NOW_MS);
          assertGatewayPageWithSecurityHeaders(rootRes, await rootRes.text());

          const apiRes = await handleFetch(
            new Request(`${badOrigin}/api/shares`, {
              headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
            }),
            env,
            NOW_MS,
          );
          assertNotFoundWithSecurityHeaders(apiRes, await apiRes.text());

          const loginRes = await handleFetch(
            new Request(`${badOrigin}/api/auth/login`, {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                Origin: badOrigin,
                "Sec-Fetch-Site": "same-origin",
              },
              body: JSON.stringify({ token: ADMIN_TOKEN }),
            }),
            env,
            NOW_MS,
          );
          assertNotFoundWithSecurityHeaders(loginRes, await loginRes.text());
        }),
      );
    });

    it("preserves single-domain backwards compatibility when ADMIN_HOST is unset or whitespace-only", async () => {
      await Promise.all(
        [undefined, "", "   "].map(async (adminHost) => {
          const env = createTestEnv();
          env.ADMIN_HOST = adminHost;
          await seedPublicShare(env, "demo");

          const portalRes = await handleFetch(new Request(`${ORIGIN}/`), env, NOW_MS);
          expect(portalRes.status).toBe(200);
          const portalBody = await portalRes.text();
          expect(portalBody).toContain("mshare — Admin Portal");
          expect(portalBody).toContain("loginForm");
          expect(portalBody).toContain(OFFICIAL_LOGO_URL);
          expect(portalBody).not.toContain('<div class="brand-mark">m</div>');

          const apiRes = await handleFetch(
            new Request(`${ORIGIN}/api/shares`, {
              headers: { Authorization: `Bearer ${ADMIN_TOKEN}` },
            }),
            env,
            NOW_MS,
          );
          expect(apiRes.status).toBe(200);
          expect(((await apiRes.json()) as { items: unknown[] }).items).toHaveLength(1);

          const redirectRes = await handleFetch(new Request(`${ORIGIN}/demo`), env, NOW_MS);
          expect(redirectRes.status).toBe(308);
          expect(redirectRes.headers.get("Location")).toBe("/demo/");

          const shareRes = await handleFetch(new Request(`${ORIGIN}/demo/`), env, NOW_MS);
          expect(shareRes.status).toBe(200);
          expect(await shareRes.text()).toBe("<h1>public-demo</h1>");
        }),
      );
    });

    it("serves /_portal/* assets only on ADMIN_HOST and returns 404 on share origin and lookalike hosts", async () => {
      const env = createTestEnv();
      env.ADMIN_HOST = "admin.share.example.com";
      env.SHARE_ORIGIN = ORIGIN;

      const assetPaths = [
        { path: "/_portal/styles.css", contentType: "text/css; charset=utf-8" },
        { path: "/_portal/api.js", contentType: "application/javascript; charset=utf-8" },
        { path: "/_portal/app.js", contentType: "application/javascript; charset=utf-8" },
      ];

      await Promise.all(
        assetPaths.map(async ({ path, contentType }) => {
          // ADMIN_HOST serves portal static assets
          const adminRes = await handleFetch(new Request(`${ADMIN_ORIGIN}${path}`), env, NOW_MS);
          expect(adminRes.status).toBe(200);
          expect(adminRes.headers.get("Content-Type")).toBe(contentType);
          expect(adminRes.headers.get("X-Frame-Options")).toBe("DENY");
          expect(adminRes.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
          expect(adminRes.headers.get("Cache-Control")).toBe("private, no-store");

          // Share origin never leaks portal JS/CSS
          const shareRes = await handleFetch(new Request(`${ORIGIN}${path}`), env, NOW_MS);
          assertNotFoundWithSecurityHeaders(shareRes, await shareRes.text());

          // Lookalike origin never leaks portal JS/CSS
          const lookalikeRes = await handleFetch(
            new Request(`https://evil-admin.share.example.com${path}`),
            env,
            NOW_MS,
          );
          assertNotFoundWithSecurityHeaders(lookalikeRes, await lookalikeRes.text());
        }),
      );

      // Unknown portal asset returns 404 on both ADMIN_HOST and share origin
      const adminMissing = await handleFetch(
        new Request(`${ADMIN_ORIGIN}/_portal/nonexistent`),
        env,
        NOW_MS,
      );
      assertNotFoundWithSecurityHeaders(adminMissing, await adminMissing.text());

      const shareMissing = await handleFetch(
        new Request(`${ORIGIN}/_portal/nonexistent`),
        env,
        NOW_MS,
      );
      assertNotFoundWithSecurityHeaders(shareMissing, await shareMissing.text());
    });
  });

  describe("opt-in search engine indexing and /robots.txt", () => {
    it("returns Disallow: / with Cache-Control: public, max-age=60 when no shares are indexable", async () => {
      const env = createTestEnv();
      await seedPublicShare(env, "non-indexable-pub");

      const res = await handleFetch(new Request(`${ORIGIN}/robots.txt`), env, NOW_MS);
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
      expect(res.headers.get("Cache-Control")).toBe("public, max-age=60");
      expect(await res.text()).toBe("User-agent: *\nDisallow: /\n");
    });

    it("lists only active, non-expired, indexable public slugs sorted lexicographically on share host", async () => {
      const env = createTestEnv();
      const store = new ShareStore(env.SHARES_KV);
      const base = {
        activeRev: "r_1",
        encryptedToken: "",
        expiresAt: null,
        enabled: true,
        spa: false,
        visits: 0,
        createdAt: "2026-06-01T00:00:00.000Z",
        updatedAt: "2026-06-01T00:00:00.000Z",
      };

      const [tokEnc, passEnc] = await Promise.all([
        encryptToken("tok-1", ADMIN_SECRET),
        encryptToken("pass-1", ADMIN_SECRET),
      ]);

      await Promise.all([
        // Active indexable public shares (unsorted order)
        store.put({ ...base, slug: "zebra-docs", mode: "public", indexable: true }),
        store.put({
          ...base,
          slug: "alpha-site",
          mode: "public",
          indexable: true,
          expiresAt: "2026-06-08T00:00:00.000Z",
        }),
        // Non-indexable public share
        store.put({ ...base, slug: "pub-hidden", mode: "public", indexable: false }),
        // Legacy public share without indexable field
        store.put({ ...base, slug: "pub-legacy", mode: "public" }),
        // Revoked indexable public share
        store.put({
          ...base,
          slug: "revoked-idx",
          mode: "public",
          indexable: true,
          enabled: false,
        }),
        // Expired indexable public share
        store.put({
          ...base,
          slug: "expired-idx",
          mode: "public",
          indexable: true,
          expiresAt: "2026-05-31T23:59:59.000Z",
        }),
        // Tampered non-public shares with indexable: true must never appear in robots.txt
        store.put({
          ...base,
          slug: "tampered-token",
          mode: "token",
          encryptedToken: tokEnc,
          indexable: true,
        }),
        store.put({
          ...base,
          slug: "tampered-pass",
          mode: "password",
          encryptedToken: passEnc,
          indexable: true,
        }),
      ]);

      const res = await handleFetch(new Request(`${ORIGIN}/robots.txt`), env, NOW_MS);
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
      expect(res.headers.get("Cache-Control")).toBe("public, max-age=60");
      expect(await res.text()).toBe(
        "User-agent: *\nAllow: /alpha-site/\nAllow: /zebra-docs/\nDisallow: /\n",
      );
    });

    it("always returns Disallow: / on ADMIN_HOST even when active indexable public shares exist", async () => {
      const env = createTestEnv();
      env.ADMIN_HOST = "admin.share.example.com";
      env.SHARE_ORIGIN = ORIGIN;
      const store = new ShareStore(env.SHARES_KV);
      await store.put({
        slug: "public-landing",
        activeRev: "r_1",
        mode: "public",
        encryptedToken: "",
        expiresAt: null,
        enabled: true,
        spa: false,
        indexable: true,
        visits: 0,
        createdAt: "2026-06-01T00:00:00.000Z",
        updatedAt: "2026-06-01T00:00:00.000Z",
      });

      const shareRobots = await handleFetch(new Request(`${ORIGIN}/robots.txt`), env, NOW_MS);
      expect(shareRobots.status).toBe(200);
      expect(await shareRobots.text()).toBe(
        "User-agent: *\nAllow: /public-landing/\nDisallow: /\n",
      );

      const adminRobots = await handleFetch(
        new Request("https://admin.share.example.com/robots.txt"),
        env,
        NOW_MS,
      );
      expect(adminRobots.status).toBe(200);
      expect(adminRobots.headers.get("Cache-Control")).toBe("public, max-age=60");
      expect(await adminRobots.text()).toBe("User-agent: *\nDisallow: /\n");
    });

    it("returns 410 Gone with X-Robots-Tag: noindex, nofollow for revoked or expired indexable public shares", async () => {
      const env = createTestEnv();
      const store = new ShareStore(env.SHARES_KV);
      const base = {
        activeRev: "r_1",
        mode: "public" as const,
        encryptedToken: "",
        spa: false,
        indexable: true,
        visits: 0,
        createdAt: "2026-06-01T00:00:00.000Z",
        updatedAt: "2026-06-01T00:00:00.000Z",
      };

      await store.put({ ...base, slug: "revoked-pub", enabled: false, expiresAt: null });
      await store.put({
        ...base,
        slug: "expired-pub",
        enabled: true,
        expiresAt: "2026-05-01T00:00:00.000Z",
      });
      await env.ASSETS_R2.put(buildR2Key("revoked-pub", "r_1", "index.html"), "<h1>revoked</h1>");
      await env.ASSETS_R2.put(buildR2Key("expired-pub", "r_1", "index.html"), "<h1>expired</h1>");

      const revokedRes = await handleFetch(new Request(`${ORIGIN}/revoked-pub/`), env, NOW_MS);
      expect(revokedRes.status).toBe(410);
      expect(revokedRes.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
      expect(revokedRes.headers.get("Referrer-Policy")).toBe("no-referrer");

      const expiredRes = await handleFetch(new Request(`${ORIGIN}/expired-pub/`), env, NOW_MS);
      expect(expiredRes.status).toBe(410);
      expect(expiredRes.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
      expect(expiredRes.headers.get("Referrer-Policy")).toBe("no-referrer");
    });
  });

  describe("dynamic root /llms.txt", () => {
    it("returns 404 with X-Robots-Tag: noindex, nofollow when no active indexable public share has llms.txt", async () => {
      const env = createTestEnv();

      // Empty store -> 404
      const emptyRes = await handleFetch(new Request(`${ORIGIN}/llms.txt`), env, NOW_MS);
      assertNotFoundWithSecurityHeaders(emptyRes, await emptyRes.text());

      // Active indexable public share without llms.txt (and with prefix-only llms.txt.bak) -> 404
      const store = new ShareStore(env.SHARES_KV);
      await store.put({
        slug: "docs-no-llms",
        activeRev: "r_1",
        mode: "public",
        encryptedToken: "",
        expiresAt: null,
        enabled: true,
        spa: false,
        indexable: true,
        visits: 0,
        createdAt: "2026-06-01T00:00:00.000Z",
        updatedAt: "2026-06-01T00:00:00.000Z",
      });
      await env.ASSETS_R2.put(buildR2Key("docs-no-llms", "r_1", "index.html"), "<h1>docs</h1>");
      await env.ASSETS_R2.put(buildR2Key("docs-no-llms", "r_1", "llms.txt.bak"), "backup");

      const res = await handleFetch(new Request(`${ORIGIN}/llms.txt`), env, NOW_MS);
      assertNotFoundWithSecurityHeaders(res, await res.text());
    });

    it("lists only active, non-expired, indexable public shares with an exact activeRev llms.txt sorted alphabetically", async () => {
      const env = createTestEnv();
      const store = new ShareStore(env.SHARES_KV);
      const base = {
        activeRev: "r_1",
        encryptedToken: "",
        expiresAt: null,
        enabled: true,
        spa: false,
        visits: 0,
        createdAt: "2026-06-01T00:00:00.000Z",
        updatedAt: "2026-06-01T00:00:00.000Z",
      };

      const [tokEnc, passEnc] = await Promise.all([
        encryptToken("tok-llms", ADMIN_SECRET),
        encryptToken("pass-llms", ADMIN_SECRET),
      ]);

      await Promise.all([
        // Active indexable public shares WITH llms.txt (inserted out of alphabetical order)
        store.put({ ...base, slug: "zebra-docs", mode: "public", indexable: true }),
        env.ASSETS_R2.put(buildR2Key("zebra-docs", "r_1", "llms.txt"), "# Zebra Docs\n"),
        store.put({
          ...base,
          slug: "alpha-site",
          mode: "public",
          indexable: true,
          expiresAt: "2026-06-08T00:00:00.000Z",
        }),
        env.ASSETS_R2.put(buildR2Key("alpha-site", "r_1", "llms.txt"), "# Alpha Site\n"),

        // Active indexable public share WITHOUT llms.txt
        store.put({ ...base, slug: "no-llms", mode: "public", indexable: true }),
        env.ASSETS_R2.put(buildR2Key("no-llms", "r_1", "index.html"), "<h1>no llms</h1>"),

        // Active indexable public share with ONLY llms.txt.bak (prefix match must be excluded)
        store.put({ ...base, slug: "prefix-only", mode: "public", indexable: true }),
        env.ASSETS_R2.put(buildR2Key("prefix-only", "r_1", "llms.txt.bak"), "# Backup\n"),

        // Active indexable public share with llms.txt ONLY in a superseded revision
        store.put({
          ...base,
          slug: "stale-rev",
          activeRev: "r_2",
          mode: "public",
          indexable: true,
        }),
        env.ASSETS_R2.put(buildR2Key("stale-rev", "r_1", "llms.txt"), "# Old Rev\n"),
        env.ASSETS_R2.put(buildR2Key("stale-rev", "r_2", "index.html"), "<h1>new rev</h1>"),

        // Active non-indexable public shares WITH llms.txt
        store.put({ ...base, slug: "pub-hidden", mode: "public", indexable: false }),
        env.ASSETS_R2.put(buildR2Key("pub-hidden", "r_1", "llms.txt"), "# Hidden\n"),
        store.put({ ...base, slug: "pub-legacy", mode: "public" }),
        env.ASSETS_R2.put(buildR2Key("pub-legacy", "r_1", "llms.txt"), "# Legacy\n"),

        // Revoked indexable public share WITH llms.txt
        store.put({
          ...base,
          slug: "revoked-llms",
          mode: "public",
          indexable: true,
          enabled: false,
        }),
        env.ASSETS_R2.put(buildR2Key("revoked-llms", "r_1", "llms.txt"), "# Revoked\n"),

        // Expired indexable public share WITH llms.txt
        store.put({
          ...base,
          slug: "expired-llms",
          mode: "public",
          indexable: true,
          expiresAt: "2026-05-31T23:59:59.000Z",
        }),
        env.ASSETS_R2.put(buildR2Key("expired-llms", "r_1", "llms.txt"), "# Expired\n"),

        // Private token and password shares WITH llms.txt (even if tampered with indexable: true)
        store.put({
          ...base,
          slug: "private-token",
          mode: "token",
          encryptedToken: tokEnc,
          indexable: true,
        }),
        env.ASSETS_R2.put(buildR2Key("private-token", "r_1", "llms.txt"), "# Secret Token\n"),
        store.put({
          ...base,
          slug: "private-pass",
          mode: "password",
          encryptedToken: passEnc,
          indexable: true,
        }),
        env.ASSETS_R2.put(buildR2Key("private-pass", "r_1", "llms.txt"), "# Secret Pass\n"),
      ]);

      const res = await handleFetch(new Request(`${ORIGIN}/llms.txt`), env, NOW_MS);
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
      expect(res.headers.get("Cache-Control")).toBe("public, max-age=60");
      expect(res.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
      expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(res.headers.get("Strict-Transport-Security")).toBe(
        "max-age=31536000; includeSubDomains",
      );
      expect(res.headers.get("X-Robots-Tag")).toBeNull();

      const body = await res.text();
      expect(body).toBe(
        [
          "# Public Shares",
          "",
          "> LLM-friendly index of public, indexable shares hosted on this mshare gateway.",
          "",
          "## Available llms.txt endpoints",
          "",
          `- [/alpha-site/](${ORIGIN}/alpha-site/llms.txt)`,
          `- [/zebra-docs/](${ORIGIN}/zebra-docs/llms.txt)`,
          "",
        ].join("\n"),
      );
    });

    it("always returns 404 with X-Robots-Tag: noindex, nofollow on ADMIN_HOST even when active indexable shares have llms.txt", async () => {
      const env = createTestEnv();
      env.ADMIN_HOST = "admin.share.example.com";
      env.SHARE_ORIGIN = ORIGIN;
      const store = new ShareStore(env.SHARES_KV);
      await store.put({
        slug: "public-docs",
        activeRev: "r_1",
        mode: "public",
        encryptedToken: "",
        expiresAt: null,
        enabled: true,
        spa: false,
        indexable: true,
        visits: 0,
        createdAt: "2026-06-01T00:00:00.000Z",
        updatedAt: "2026-06-01T00:00:00.000Z",
      });
      await env.ASSETS_R2.put(buildR2Key("public-docs", "r_1", "llms.txt"), "# Public Docs\n");

      // Share host serves 200 with the listing
      const shareRes = await handleFetch(new Request(`${ORIGIN}/llms.txt`), env, NOW_MS);
      expect(shareRes.status).toBe(200);
      expect(await shareRes.text()).toContain(`- [/public-docs/](${ORIGIN}/public-docs/llms.txt)`);

      // ADMIN_HOST always returns 404 with X-Robots-Tag: noindex, nofollow
      const adminRes = await handleFetch(
        new Request("https://admin.share.example.com/llms.txt"),
        env,
        NOW_MS,
      );
      assertNotFoundWithSecurityHeaders(adminRes, await adminRes.text());
    });
  });

  describe("visitor status pages and HIDE_BRANDING opt-out", () => {
    it("renders branded 404 HTML for browser requests to unknown slugs without reflecting the slug, while keeping MISS_RATE_LIMITER first", async () => {
      const env = createTestEnv();
      let calls = 0;
      env.MISS_RATE_LIMITER = {
        limit: async () => {
          calls += 1;
          return { success: calls <= 1 };
        },
      };

      const browserHeaders = {
        Accept: "text/html,application/xhtml+xml",
        "Sec-Fetch-Dest": "document",
      };

      const res404 = await handleFetch(
        new Request(`${ORIGIN}/nonexistent-secret-slug/`, { headers: browserHeaders }),
        env,
        NOW_MS,
      );
      expect(res404.status).toBe(404);
      expect(res404.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
      expect(res404.headers.get("X-Frame-Options")).toBe("DENY");
      expect(res404.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
      const html = await res404.text();
      expect(html).toContain("Share not found");
      expect(html).toContain("404 · NOT FOUND");
      expect(html).toContain("https://share.minorcell.dev/mshare/");
      expect(html).not.toContain("nonexistent-secret-slug");

      const res429 = await handleFetch(
        new Request(`${ORIGIN}/another-missing/`, { headers: browserHeaders }),
        env,
        NOW_MS,
      );
      expect(res429.status).toBe(429);
      expect(res429.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
      expect(res429.headers.get("Retry-After")).toBe("60");
    });

    it("propagates HIDE_BRANDING=true across gateway root, unlock gate, and 404/410 status pages without touching hosted HTML", async () => {
      const env = createTestEnv();
      env.ADMIN_HOST = "admin.share.example.com";
      env.SHARE_ORIGIN = ORIGIN;
      env.HIDE_BRANDING = "true";

      const store = new ShareStore(env.SHARES_KV);
      const enc = await encryptToken("pass1234", ADMIN_SECRET);
      await store.put({
        slug: "client-deck",
        activeRev: "r_1",
        mode: "password",
        encryptedToken: enc,
        expiresAt: null,
        enabled: true,
        spa: false,
        visits: 0,
        createdAt: "2026-06-01T00:00:00.000Z",
        updatedAt: "2026-06-01T00:00:00.000Z",
      });
      await store.put({
        slug: "raw-public",
        activeRev: "r_1",
        mode: "public",
        encryptedToken: "",
        expiresAt: null,
        enabled: true,
        spa: false,
        visits: 0,
        createdAt: "2026-06-01T00:00:00.000Z",
        updatedAt: "2026-06-01T00:00:00.000Z",
      });
      const rawHtml = "<!doctype html><html><body><h1>Untouched</h1></body></html>";
      await env.ASSETS_R2.put(buildR2Key("raw-public", "r_1", "index.html"), rawHtml);

      const browserHeaders = { Accept: "text/html" };

      const gatewayRes = await handleFetch(
        new Request(`${ORIGIN}/`, { headers: browserHeaders }),
        env,
        NOW_MS,
      );
      expect(gatewayRes.status).toBe(200);
      expect(await gatewayRes.text()).not.toContain("mshare");

      const gateRes = await handleFetch(
        new Request(`${ORIGIN}/client-deck/`, { headers: browserHeaders }),
        env,
        NOW_MS,
      );
      expect(gateRes.status).toBe(401);
      expect(await gateRes.text()).not.toContain("mshare");

      const missingRes = await handleFetch(
        new Request(`${ORIGIN}/missing-slug/`, { headers: browserHeaders }),
        env,
        NOW_MS,
      );
      expect(missingRes.status).toBe(404);
      expect(await missingRes.text()).not.toContain("mshare");

      const hostedRes = await handleFetch(
        new Request(`${ORIGIN}/raw-public/`, { headers: browserHeaders }),
        env,
        NOW_MS,
      );
      expect(hostedRes.status).toBe(200);
      expect(await hostedRes.text()).toBe(rawHtml);
    });
  });

  it("returns 404 directly for invalid or reserved bare paths without 308 redirect or KV lookups", async () => {
    const env = createTestEnv();
    const kvGet = vi.spyOn(env.SHARES_KV, "get");

    for (const path of ["/favicon.ico", "/security.txt", "/.env", "/config.json"]) {
      // eslint-disable-next-line no-await-in-loop -- Sequential check of invalid bare paths
      const res = await handleFetch(new Request(`${ORIGIN}${path}`), env, NOW_MS);
      // eslint-disable-next-line no-await-in-loop -- Read response text per assertion
      assertNotFoundWithSecurityHeaders(res, await res.text());
    }

    // Subpath under an invalid slug also skips KV lookup while returning 404
    const nested = await handleFetch(
      new Request(`${ORIGIN}/.well-known/security.txt`),
      env,
      NOW_MS,
    );
    expect(nested.status).toBe(404);
    expect(kvGet).not.toHaveBeenCalled();
  });
});
