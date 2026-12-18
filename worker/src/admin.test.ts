import { describe, expect, it } from "vitest";
import { handleAdminRequest, isUpdateCheckDisabled, type ShareAdminView } from "./admin.ts";
import { DEFAULT_EXPIRED_GRACE_MS } from "./cleanup.ts";
import { encryptToken } from "./crypto.ts";
import type { Env, KVStore, R2BucketLike, R2ObjectLike } from "./env.ts";
import { handleFetch } from "./index.ts";
import { ShareStore } from "./share.ts";
import { WORKER_VERSION } from "./version.ts";

const ADMIN_TOKEN = "super-admin-token";
const ADMIN_SECRET = "super-admin-secret";
const ORIGIN = "https://share.example.com";
const NOW_MS = Date.parse("2026-06-01T00:00:00.000Z");

/** 构造用于管理接口测试的内存 Env */
function createTestEnv(): {
  env: Env;
  kvMap: Map<string, string>;
  r2Map: Map<string, R2ObjectLike>;
} {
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
      const keys = Array.from(r2Map.keys()).filter((k) => k.startsWith(prefix));
      return { objects: keys.map((key) => ({ key })), truncated: false };
    },
  };

  return {
    env: { SHARES_KV, ASSETS_R2, ADMIN_TOKEN, ADMIN_SECRET },
    kvMap,
    r2Map,
  };
}

function authRequest(path: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  if (!headers.has("Authorization")) {
    headers.set("Authorization", `Bearer ${ADMIN_TOKEN}`);
  }
  return new Request(`${ORIGIN}/api${path}`, { ...init, headers });
}

function cookieRequest(path: string, cookieHeader: string, init: RequestInit = {}): Request {
  const headers = new Headers(init.headers);
  headers.set("Cookie", cookieHeader);
  return new Request(`${ORIGIN}/api${path}`, { ...init, headers });
}

async function loginAndGetCookie(env: Env, nowMs = NOW_MS): Promise<string> {
  const res = await handleAdminRequest(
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
    nowMs,
  );
  expect(res.status).toBe(200);
  const setCookie = res.headers.get("Set-Cookie") ?? "";
  return setCookie.split(";")[0];
}

describe("admin", () => {
  describe("鉴权校验", () => {
    it("缺少 Authorization、非 Bearer 前缀或口令不匹配时返回 401", async () => {
      const { env } = createTestEnv();

      const r1 = await handleAdminRequest(new Request(`${ORIGIN}/api/shares`), env, NOW_MS);
      expect(r1.status).toBe(401);

      const r2 = await handleAdminRequest(
        new Request(`${ORIGIN}/api/shares`, {
          headers: { Authorization: "Basic abc" },
        }),
        env,
        NOW_MS,
      );
      expect(r2.status).toBe(401);

      const r3 = await handleAdminRequest(
        new Request(`${ORIGIN}/api/shares`, {
          headers: { Authorization: "Bearer wrong-token" },
        }),
        env,
        NOW_MS,
      );
      expect(r3.status).toBe(401);
    });

    it("鉴权失败受 API_AUTH_RATE_LIMITER 限流返回 429，合法管理员请求不受影响", async () => {
      const { env } = createTestEnv();
      let failedCalls = 0;
      env.API_AUTH_RATE_LIMITER = {
        async limit() {
          failedCalls += 1;
          return { success: failedCalls <= 1 };
        },
      };

      // 合法请求不消耗 API_AUTH_RATE_LIMITER
      const ok1 = await handleAdminRequest(authRequest("/shares"), env, NOW_MS);
      const ok2 = await handleAdminRequest(authRequest("/shares"), env, NOW_MS);
      expect(ok1.status).toBe(200);
      expect(ok2.status).toBe(200);
      expect(failedCalls).toBe(0);

      // 非法请求第 1 次 401，第 2 次超限 429
      const bad1 = await handleAdminRequest(
        new Request(`${ORIGIN}/api/shares`, {
          headers: { Authorization: "Bearer wrong", "CF-Connecting-IP": "198.51.100.7" },
        }),
        env,
        NOW_MS,
      );
      expect(bad1.status).toBe(401);

      const bad2 = await handleAdminRequest(
        new Request(`${ORIGIN}/api/shares`, {
          headers: { Authorization: "Bearer wrong", "CF-Connecting-IP": "198.51.100.7" },
        }),
        env,
        NOW_MS,
      );
      expect(bad2.status).toBe(429);
      expect(bad2.headers.get("Retry-After")).toBe("60");
      expect(await bad2.json()).toEqual({
        error: "rate_limited",
        message: "Too many requests. Please try again later.",
      });
    });
  });

  describe("Admin 会话登录与登出 /auth/login & /auth/logout", () => {
    it("有效口令登录返回 200 并设置完整安全属性的 HttpOnly Cookie", async () => {
      const { env } = createTestEnv();
      let rateLimitCalls = 0;
      env.API_AUTH_RATE_LIMITER = {
        async limit() {
          rateLimitCalls += 1;
          return { success: true };
        },
      };

      const res = await handleAdminRequest(
        new Request(`${ORIGIN}/api/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: ORIGIN,
            "Sec-Fetch-Site": "same-origin",
          },
          body: JSON.stringify({ token: `  ${ADMIN_TOKEN}  ` }),
        }),
        env,
        NOW_MS,
      );

      expect(res.status).toBe(200);
      expect(rateLimitCalls).toBe(1);
      expect(await res.json()).toEqual({
        ok: true,
        expiresAt: new Date(NOW_MS + 12 * 3600 * 1000).toISOString(),
      });

      const setCookie = res.headers.get("Set-Cookie") ?? "";
      expect(setCookie).toMatch(/^mshare_admin_session=\d+\.[0-9a-f]{64};/);
      expect(setCookie).toContain("Path=/api");
      expect(setCookie).toContain("HttpOnly");
      expect(setCookie).toContain("Secure");
      expect(setCookie).toContain("SameSite=Strict");
      expect(setCookie).toContain("Max-Age=43200");
      expect(res.headers.get("Cache-Control")).toBe("no-store");
    });

    it("无效口令返回 401 且受 API_AUTH_RATE_LIMITER 限流返回 429 + Retry-After", async () => {
      const { env } = createTestEnv();
      let calls = 0;
      env.API_AUTH_RATE_LIMITER = {
        async limit() {
          calls += 1;
          return { success: calls <= 1 };
        },
      };

      const r1 = await handleAdminRequest(
        new Request(`${ORIGIN}/api/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.9" },
          body: JSON.stringify({ token: "wrong-token" }),
        }),
        env,
        NOW_MS,
      );
      expect(r1.status).toBe(401);
      expect(r1.headers.get("Set-Cookie")).toBeNull();

      const r2 = await handleAdminRequest(
        new Request(`${ORIGIN}/api/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "CF-Connecting-IP": "198.51.100.9" },
          body: JSON.stringify({ token: "wrong-token" }),
        }),
        env,
        NOW_MS,
      );
      expect(r2.status).toBe(429);
      expect(r2.headers.get("Retry-After")).toBe("60");
      expect(r2.headers.get("Set-Cookie")).toBeNull();
    });

    it("rate-limits POST /api/auth/login with 429 even when the correct ADMIN_TOKEN is supplied", async () => {
      const { env } = createTestEnv();
      env.API_AUTH_RATE_LIMITER = {
        async limit() {
          return { success: false };
        },
      };

      const res = await handleAdminRequest(
        new Request(`${ORIGIN}/api/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: ORIGIN,
            "Sec-Fetch-Site": "same-origin",
            "CF-Connecting-IP": "198.51.100.12",
          },
          body: JSON.stringify({ token: ADMIN_TOKEN }),
        }),
        env,
        NOW_MS,
      );
      expect(res.status).toBe(429);
      expect(res.headers.get("Retry-After")).toBe("60");
      expect(res.headers.get("Set-Cookie")).toBeNull();
      expect(await res.json()).toEqual({
        error: "rate_limited",
        message: "Too many requests. Please try again later.",
      });
    });

    it("登录请求体为非法 JSON 时返回 400，非字符串或缺失 token 返回 401", async () => {
      const { env } = createTestEnv();

      const badJson = await handleAdminRequest(
        new Request(`${ORIGIN}/api/auth/login`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: "{not-valid-json",
        }),
        env,
        NOW_MS,
      );
      expect(badJson.status).toBe(400);
      expect(await badJson.json()).toEqual({
        error: "invalid_input",
        message: "Invalid request body.",
      });

      await Promise.all(
        [{ token: 12345 }, {}, null, { token: "" }, { token: "   " }].map(async (payload) => {
          const res = await handleAdminRequest(
            new Request(`${ORIGIN}/api/auth/login`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(payload),
            }),
            env,
            NOW_MS,
          );
          expect(res.status).toBe(401);
          expect(res.headers.get("Set-Cookie")).toBeNull();
        }),
      );
    });

    it("/auth/login 与 /auth/logout 拒绝跨站 Origin 或 Sec-Fetch-Site 并返回 403", async () => {
      const { env } = createTestEnv();
      const forbiddenHeaderCases: Array<Record<string, string>> = [
        { Origin: "https://evil.example" },
        { Origin: "null" },
        { "Sec-Fetch-Site": "cross-site" },
        { "Sec-Fetch-Site": "same-site" },
        { Origin: ORIGIN, "Sec-Fetch-Site": "cross-site" },
      ];

      await Promise.all(
        forbiddenHeaderCases.map(async (headers) => {
          const [loginRes, logoutRes] = await Promise.all([
            handleAdminRequest(
              new Request(`${ORIGIN}/api/auth/login`, {
                method: "POST",
                headers: { "Content-Type": "application/json", ...headers },
                body: JSON.stringify({ token: ADMIN_TOKEN }),
              }),
              env,
              NOW_MS,
            ),
            handleAdminRequest(
              new Request(`${ORIGIN}/api/auth/logout`, {
                method: "POST",
                headers,
              }),
              env,
              NOW_MS,
            ),
          ]);
          expect(loginRes.status).toBe(403);
          expect(loginRes.headers.get("Set-Cookie")).toBeNull();
          expect(logoutRes.status).toBe(403);
          expect(logoutRes.headers.get("Set-Cookie")).toBeNull();
        }),
      );
    });

    it("/auth/logout 返回 200 并以相同安全标志清除 Cookie（Max-Age=0）", async () => {
      const { env } = createTestEnv();

      const res = await handleAdminRequest(
        new Request(`${ORIGIN}/api/auth/logout`, {
          method: "POST",
          headers: { Origin: ORIGIN, "Sec-Fetch-Site": "none" },
        }),
        env,
        NOW_MS,
      );

      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ ok: true });
      expect(res.headers.get("Set-Cookie")).toBe(
        "mshare_admin_session=; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=0",
      );
    });
  });

  describe("Cookie 鉴权与跨站写操作防护", () => {
    it("有效会话 Cookie 可鉴权 GET/PATCH/POST revoke/DELETE 全链路", async () => {
      const { env } = createTestEnv();
      const cookie = await loginAndGetCookie(env, NOW_MS);

      // 使用 Bearer 预置分享项
      const commitRes = await handleAdminRequest(
        authRequest("/shares/portal-demo/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "r_1", mode: "token", token: "tok-1" }),
        }),
        env,
        NOW_MS,
      );
      expect(commitRes.status).toBe(200);

      // GET /api/shares
      const listRes = await handleAdminRequest(
        cookieRequest("/shares", cookie, { headers: { "Sec-Fetch-Site": "same-origin" } }),
        env,
        NOW_MS + 1000,
      );
      expect(listRes.status).toBe(200);
      expect(((await listRes.json()) as { items: ShareAdminView[] }).items).toHaveLength(1);

      // PATCH /api/shares/:slug（同源放行）
      const patchRes = await handleAdminRequest(
        cookieRequest("/shares/portal-demo", cookie, {
          method: "PATCH",
          headers: {
            "Content-Type": "application/json",
            Origin: ORIGIN,
            "Sec-Fetch-Site": "same-origin",
          },
          body: JSON.stringify({ spa: true }),
        }),
        env,
        NOW_MS + 2000,
      );
      expect(patchRes.status).toBe(200);
      expect(((await patchRes.json()) as ShareAdminView).spa).toBe(true);

      // POST /api/shares/:slug/revoke（Sec-Fetch-Site: none 放行）
      const revokeRes = await handleAdminRequest(
        cookieRequest("/shares/portal-demo/revoke", cookie, {
          method: "POST",
          headers: { "Sec-Fetch-Site": "none" },
        }),
        env,
        NOW_MS + 3000,
      );
      expect(revokeRes.status).toBe(200);
      expect(((await revokeRes.json()) as ShareAdminView).enabled).toBe(false);

      // DELETE /api/shares/:slug
      const delRes = await handleAdminRequest(
        cookieRequest("/shares/portal-demo", cookie, {
          method: "DELETE",
          headers: { Origin: ORIGIN, "Sec-Fetch-Site": "same-origin" },
        }),
        env,
        NOW_MS + 4000,
      );
      expect(delRes.status).toBe(200);
      expect(await delRes.json()).toEqual({ ok: true, slug: "portal-demo", deletedFiles: 0 });
    });

    it("多 Cookie 与畸形片段可正确解析，过期、伪造或密钥轮换后的 Cookie 返回 401", async () => {
      const { env } = createTestEnv();
      const cookie = await loginAndGetCookie(env, NOW_MS);

      // 多 Cookie 且包含无 '=' 的畸形片段与其他键值
      const multiCookie = `foo=bar; malformed_without_eq; other=a=b; ${cookie}; trailing=1`;
      const okRes = await handleAdminRequest(
        cookieRequest("/shares", multiCookie),
        env,
        NOW_MS + 1000,
      );
      expect(okRes.status).toBe(200);

      // 仅含无关或畸形 Cookie
      const missingRes = await handleAdminRequest(
        cookieRequest("/shares", "malformed; foo=bar"),
        env,
        NOW_MS + 1000,
      );
      expect(missingRes.status).toBe(401);

      // 伪造 Cookie
      const forgedRes = await handleAdminRequest(
        cookieRequest("/shares", `mshare_admin_session=${NOW_MS + 60_000}.${"a".repeat(64)}`),
        env,
        NOW_MS + 1000,
      );
      expect(forgedRes.status).toBe(401);

      // 恰好过期（12h 后）
      const expiredRes = await handleAdminRequest(
        cookieRequest("/shares", cookie),
        env,
        NOW_MS + 12 * 3600 * 1000,
      );
      expect(expiredRes.status).toBe(401);

      // 轮换 ADMIN_TOKEN 或 ADMIN_SECRET 后旧会话失效
      const rotatedTokenRes = await handleAdminRequest(
        cookieRequest("/shares", cookie),
        { ...env, ADMIN_TOKEN: "rotated-admin-token" },
        NOW_MS + 1000,
      );
      expect(rotatedTokenRes.status).toBe(401);

      const rotatedSecretRes = await handleAdminRequest(
        cookieRequest("/shares", cookie),
        { ...env, ADMIN_SECRET: "rotated-admin-secret" },
        NOW_MS + 1000,
      );
      expect(rotatedSecretRes.status).toBe(401);
    });

    it("Cookie 鉴权的写操作拒绝跨站 Origin 或 Sec-Fetch-Site，GET/HEAD 与 Bearer CLI 不受影响", async () => {
      const { env } = createTestEnv();
      const cookie = await loginAndGetCookie(env, NOW_MS);

      await handleAdminRequest(
        authRequest("/shares/csrf-demo/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "r_1", mode: "public" }),
        }),
        env,
        NOW_MS,
      );

      // POST / PATCH / DELETE 携带错误 Origin 或 cross-site 均返回 403
      const csrfRequests = [
        cookieRequest("/shares/csrf-demo/revoke", cookie, {
          method: "POST",
          headers: { Origin: "https://evil.example" },
        }),
        cookieRequest("/shares/csrf-demo", cookie, {
          method: "PATCH",
          headers: { "Sec-Fetch-Site": "cross-site" },
          body: JSON.stringify({ enabled: false }),
        }),
        cookieRequest("/shares/csrf-demo", cookie, {
          method: "DELETE",
          headers: { Origin: ORIGIN, "Sec-Fetch-Site": "cross-site" },
        }),
        cookieRequest("/shares/csrf-demo", cookie, {
          method: "DELETE",
          headers: { "Sec-Fetch-Site": "same-site" },
        }),
      ];

      await Promise.all(
        csrfRequests.map(async (req) => {
          const res = await handleAdminRequest(req, env, NOW_MS + 1000);
          expect(res.status).toBe(403);
          expect(await res.json()).toEqual({
            error: "forbidden",
            message: "Cross-origin request rejected.",
          });
        }),
      );

      // HEAD 与 GET 不触发写操作跨站拦截（HEAD 走路由返回 404 而非 403）
      const headRes = await handleAdminRequest(
        cookieRequest("/shares", cookie, {
          method: "HEAD",
          headers: { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" },
        }),
        env,
        NOW_MS + 1000,
      );
      expect(headRes.status).toBe(404);

      const getRes = await handleAdminRequest(
        cookieRequest("/shares", cookie, {
          method: "GET",
          headers: { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" },
        }),
        env,
        NOW_MS + 1000,
      );
      expect(getRes.status).toBe(200);

      // 回归：Bearer CLI 请求即使带有任意 Origin/Sec-Fetch-Site 仍正常工作
      const bearerPatch = await handleAdminRequest(
        authRequest("/shares/csrf-demo", {
          method: "PATCH",
          headers: { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" },
          body: JSON.stringify({ spa: true }),
        }),
        env,
        NOW_MS + 2000,
      );
      expect(bearerPatch.status).toBe(200);
      expect(((await bearerPatch.json()) as ShareAdminView).spa).toBe(true);
    });
  });

  describe("文件上传 PUT /shares/:slug/revisions/:rev/files/*", () => {
    it("合法参数上传成功，支持显式与自动推断 Content-Type", async () => {
      const { env, r2Map } = createTestEnv();

      const res1 = await handleAdminRequest(
        authRequest("/shares/demo/revisions/r_1/files/index.html", {
          method: "PUT",
          headers: { "Content-Type": "text/html; charset=utf-8" },
          body: "<h1>hello</h1>",
        }),
        env,
        NOW_MS,
      );
      expect(res1.status).toBe(200);
      expect(await res1.json()).toEqual({
        ok: true,
        key: "releases/demo/r_1/index.html",
        size: 14,
      });

      // 不传 Content-Type 时回退 guessContentType
      const res2 = await handleAdminRequest(
        authRequest("/shares/demo/revisions/r_1/files/assets/app.js", {
          method: "PUT",
          body: new Uint8Array([1, 2, 3]),
        }),
        env,
        NOW_MS,
      );
      expect(res2.status).toBe(200);
      expect(r2Map.get("releases/demo/r_1/assets/app.js")?.httpMetadata?.contentType).toBe(
        "application/javascript; charset=utf-8",
      );
    });

    it("slug、rev 或相对路径包含 .. 时返回 400", async () => {
      const { env } = createTestEnv();

      const badSlug = await handleAdminRequest(
        authRequest("/shares/api/revisions/r_1/files/index.html", { method: "PUT", body: "a" }),
        env,
        NOW_MS,
      );
      expect(badSlug.status).toBe(400);

      const badRev = await handleAdminRequest(
        authRequest("/shares/demo/revisions/bad.rev/files/index.html", {
          method: "PUT",
          body: "a",
        }),
        env,
        NOW_MS,
      );
      expect(badRev.status).toBe(400);

      const badPath = await handleAdminRequest(
        authRequest("/shares/demo/revisions/r_1/files/a..b/index.html", {
          method: "PUT",
          body: "a",
        }),
        env,
        NOW_MS,
      );
      expect(badPath.status).toBe(400);
    });

    it("streams request.body directly to R2 when Content-Length is known and uses uploaded.size or parsedLength", async () => {
      const { env } = createTestEnv();
      const recordedBodies: Array<unknown> = [];
      let putReturnValue: { size?: number } | undefined = { size: 42 };

      env.ASSETS_R2 = {
        ...env.ASSETS_R2,
        async put(_key, value) {
          recordedBodies.push(value);
          return putReturnValue as unknown as void;
        },
      };

      const payload = new TextEncoder().encode("streaming-body-content");

      // Case 1: R2 put returns { size } -> response uses uploaded.size
      const resWithR2Size = await handleAdminRequest(
        authRequest("/shares/demo/revisions/r_1/files/bundle.js", {
          method: "PUT",
          headers: {
            "Content-Type": "application/javascript",
            "Content-Length": String(payload.byteLength),
          },
          body: payload,
        }),
        env,
        NOW_MS,
      );
      expect(resWithR2Size.status).toBe(200);
      expect(await resWithR2Size.json()).toEqual({
        ok: true,
        key: "releases/demo/r_1/bundle.js",
        size: 42,
      });
      expect(recordedBodies[0]).toBeInstanceOf(ReadableStream);

      // Case 2: R2 put returns undefined -> response falls back to parsedLength
      putReturnValue = undefined;
      const resFallbackLength = await handleAdminRequest(
        authRequest("/shares/demo/revisions/r_1/files/bundle2.js", {
          method: "PUT",
          headers: {
            "Content-Type": "application/javascript",
            "Content-Length": String(payload.byteLength),
          },
          body: payload,
        }),
        env,
        NOW_MS,
      );
      expect(resFallbackLength.status).toBe(200);
      expect(await resFallbackLength.json()).toEqual({
        ok: true,
        key: "releases/demo/r_1/bundle2.js",
        size: payload.byteLength,
      });
      expect(recordedBodies[1]).toBeInstanceOf(ReadableStream);
    });

    it("falls back to request.arrayBuffer() when Content-Length is omitted, invalid, or body is null", async () => {
      const { env } = createTestEnv();
      const recordedBodies: Array<unknown> = [];

      env.ASSETS_R2 = {
        ...env.ASSETS_R2,
        async put(_key, value) {
          recordedBodies.push(value);
        },
      };

      // Omitted Content-Length
      const resNoLength = await handleAdminRequest(
        authRequest("/shares/demo/revisions/r_1/files/no-len.txt", {
          method: "PUT",
          body: "hello",
        }),
        env,
        NOW_MS,
      );
      expect(resNoLength.status).toBe(200);
      expect(await resNoLength.json()).toEqual({
        ok: true,
        key: "releases/demo/r_1/no-len.txt",
        size: 5,
      });
      expect(recordedBodies[0]).toBeInstanceOf(ArrayBuffer);

      // Invalid Content-Length (negative)
      const resInvalidLength = await handleAdminRequest(
        authRequest("/shares/demo/revisions/r_1/files/bad-len.txt", {
          method: "PUT",
          headers: { "Content-Length": "-5" },
          body: "world!",
        }),
        env,
        NOW_MS,
      );
      expect(resInvalidLength.status).toBe(200);
      expect(await resInvalidLength.json()).toEqual({
        ok: true,
        key: "releases/demo/r_1/bad-len.txt",
        size: 6,
      });
      expect(recordedBodies[1]).toBeInstanceOf(ArrayBuffer);

      // Null request body even with Content-Length: 0
      const resNullBody = await handleAdminRequest(
        authRequest("/shares/demo/revisions/r_1/files/empty.txt", {
          method: "PUT",
          headers: { "Content-Length": "0" },
        }),
        env,
        NOW_MS,
      );
      expect(resNullBody.status).toBe(200);
      expect(await resNullBody.json()).toEqual({
        ok: true,
        key: "releases/demo/r_1/empty.txt",
        size: 0,
      });
      expect(recordedBodies[2]).toBeInstanceOf(ArrayBuffer);
    });
  });

  describe("提交发布 POST /shares/:slug/commit", () => {
    it("校验 slug、rev、mode 与 ttl 参数合法性", async () => {
      const { env } = createTestEnv();

      const badSlug = await handleAdminRequest(
        authRequest("/shares/BadSlug/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "r_1" }),
        }),
        env,
        NOW_MS,
      );
      expect(badSlug.status).toBe(400);

      const badRev = await handleAdminRequest(
        authRequest("/shares/demo/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "" }),
        }),
        env,
        NOW_MS,
      );
      expect(badRev.status).toBe(400);

      const badMode = await handleAdminRequest(
        authRequest("/shares/demo/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "r_1", mode: "invalid" }),
        }),
        env,
        NOW_MS,
      );
      expect(badMode.status).toBe(400);

      const badTtl = await handleAdminRequest(
        authRequest("/shares/demo/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "r_1", ttl: "99w" }),
        }),
        env,
        NOW_MS,
      );
      expect(badTtl.status).toBe(400);
    });

    it("支持新建默认分享、public 分享、自定义 token 以及重复提交保留/轮换口令", async () => {
      const { env } = createTestEnv();

      // 新建默认 token 模式（默认 7d，随机口令）
      const createRes = await handleAdminRequest(
        authRequest("/shares/demo/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "r_1" }),
        }),
        env,
        NOW_MS,
      );
      expect(createRes.status).toBe(200);
      const created = (await createRes.json()) as ShareAdminView;
      expect(created.slug).toBe("demo");
      expect(created.mode).toBe("token");
      expect(created.token).toMatch(/^[2-9A-HJ-NP-Za-km-z]{12}$/);
      expect(created.shareUrl).toBe(`${ORIGIN}/demo/?token=${created.token}`);
      expect(created.expiresAt).toBe("2026-06-08T00:00:00.000Z");
      expect(created.spa).toBe(false);

      // 再次提交不传 mode/ttl/token：保留原有配置与口令
      const keepRes = await handleAdminRequest(
        authRequest("/shares/demo/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "r_2" }),
        }),
        env,
        NOW_MS + 1000,
      );
      const kept = (await keepRes.json()) as ShareAdminView;
      expect(kept.activeRev).toBe("r_2");
      expect(kept.token).toBe(created.token);
      expect(kept.expiresAt).toBe(created.expiresAt);
      expect(kept.createdAt).toBe(created.createdAt);

      // 轮换口令与自定义口令
      const rotateRes = await handleAdminRequest(
        authRequest("/shares/demo/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "r_3", rotateToken: true, ttl: "1d", spa: true }),
        }),
        env,
        NOW_MS + 2000,
      );
      const rotated = (await rotateRes.json()) as ShareAdminView;
      expect(rotated.token).not.toBe(created.token);
      expect(rotated.token).toMatch(/^[2-9A-HJ-NP-Za-km-z]{12}$/);
      expect(rotated.spa).toBe(true);

      const customRes = await handleAdminRequest(
        authRequest("/shares/pass-demo/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "r_1", mode: "password", token: "my-pass", ttl: "never" }),
        }),
        env,
        NOW_MS,
      );
      const custom = (await customRes.json()) as ShareAdminView;
      expect(custom.mode).toBe("password");
      expect(custom.token).toBe("my-pass");
      expect(custom.shareUrl).toBe(`${ORIGIN}/pass-demo/`);
      expect(custom.expiresAt).toBeNull();

      // public 模式无口令
      const pubRes = await handleAdminRequest(
        authRequest("/shares/pub-demo/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "r_1", mode: "public", ttl: "never" }),
        }),
        env,
        NOW_MS,
      );
      const pub = (await pubRes.json()) as ShareAdminView;
      expect(pub.mode).toBe("public");
      expect(pub.token).toBe("");
      expect(pub.shareUrl).toBe(`${ORIGIN}/pub-demo/`);
    });
  });

  describe("列表、详情、更新、下线与删除", () => {
    it("GET /shares 返回全部视图并支持默认 nowMs 参数", async () => {
      const { env } = createTestEnv();
      const store = new ShareStore(env.SHARES_KV);
      await store.put({
        slug: "s1",
        activeRev: "r_1",
        mode: "token",
        encryptedToken: await encryptToken("tok1", ADMIN_SECRET),
        expiresAt: null,
        enabled: true,
        spa: false,
        visits: 3,
        createdAt: "2026-06-01T00:00:00.000Z",
        updatedAt: "2026-06-01T00:00:00.000Z",
      });

      const res = await handleAdminRequest(authRequest("/shares"), env);
      expect(res.status).toBe(200);
      const data = (await res.json()) as { items: ShareAdminView[] };
      expect(data.items).toHaveLength(1);
      expect(data.items[0].slug).toBe("s1");
      expect(data.items[0].visits).toBe(3);
    });

    it("POST /shares/:slug/revoke 处理存在与不存在分支", async () => {
      const { env } = createTestEnv();

      const missing = await handleAdminRequest(
        authRequest("/shares/missing/revoke", { method: "POST" }),
        env,
        NOW_MS,
      );
      expect(missing.status).toBe(404);

      await handleAdminRequest(
        authRequest("/shares/demo/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "r_1", mode: "public" }),
        }),
        env,
        NOW_MS,
      );

      const revoked = await handleAdminRequest(
        authRequest("/shares/demo/revoke", { method: "POST" }),
        env,
        NOW_MS + 1000,
      );
      expect(revoked.status).toBe(200);
      expect(((await revoked.json()) as ShareAdminView).enabled).toBe(false);
    });

    it("GET / PATCH / DELETE /shares/:slug 覆盖全部分支与错误场景", async () => {
      const { env } = createTestEnv();

      // 不存在返回 404
      const missingGet = await handleAdminRequest(authRequest("/shares/nope"), env, NOW_MS);
      expect(missingGet.status).toBe(404);

      // 创建并上传文件
      await handleAdminRequest(
        authRequest("/shares/demo/revisions/r_1/files/index.html", {
          method: "PUT",
          body: "<h1>demo</h1>",
        }),
        env,
        NOW_MS,
      );
      await handleAdminRequest(
        authRequest("/shares/demo/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "r_1", mode: "token", token: "init-tok" }),
        }),
        env,
        NOW_MS,
      );

      // GET 详情
      const detail = await handleAdminRequest(authRequest("/shares/demo"), env, NOW_MS);
      expect(detail.status).toBe(200);
      expect(((await detail.json()) as ShareAdminView).token).toBe("init-tok");

      // PATCH 非法 mode / ttl
      const badMode = await handleAdminRequest(
        authRequest("/shares/demo", {
          method: "PATCH",
          body: JSON.stringify({ mode: "wrong" }),
        }),
        env,
        NOW_MS,
      );
      expect(badMode.status).toBe(400);

      const badTtl = await handleAdminRequest(
        authRequest("/shares/demo", {
          method: "PATCH",
          body: JSON.stringify({ ttl: "0d" }),
        }),
        env,
        NOW_MS,
      );
      expect(badTtl.status).toBe(400);

      // PATCH 保留原口令（仅改 ttl/enabled/spa）
      const p1 = await handleAdminRequest(
        authRequest("/shares/demo", {
          method: "PATCH",
          body: JSON.stringify({ ttl: "14d", enabled: false, spa: true }),
        }),
        env,
        NOW_MS,
      );
      const v1 = (await p1.json()) as ShareAdminView;
      expect(v1.token).toBe("init-tok");
      expect(v1.enabled).toBe(false);
      expect(v1.spa).toBe(true);

      // PATCH 指定新口令
      const p2 = await handleAdminRequest(
        authRequest("/shares/demo", {
          method: "PATCH",
          body: JSON.stringify({ token: "custom-tok", enabled: true }),
        }),
        env,
        NOW_MS,
      );
      expect(((await p2.json()) as ShareAdminView).token).toBe("custom-tok");

      // PATCH 切到 public 清空口令
      const p3 = await handleAdminRequest(
        authRequest("/shares/demo", {
          method: "PATCH",
          body: JSON.stringify({ mode: "public" }),
        }),
        env,
        NOW_MS,
      );
      const v3 = (await p3.json()) as ShareAdminView;
      expect(v3.mode).toBe("public");
      expect(v3.token).toBe("");

      // PATCH 从 public 切回 token 自动生成新口令
      const p4 = await handleAdminRequest(
        authRequest("/shares/demo", {
          method: "PATCH",
          body: JSON.stringify({ mode: "token" }),
        }),
        env,
        NOW_MS,
      );
      const v4 = (await p4.json()) as ShareAdminView;
      expect(v4.mode).toBe("token");
      expect(v4.token).toMatch(/^[2-9A-HJ-NP-Za-km-z]{12}$/);

      // PATCH 轮换口令
      const p5 = await handleAdminRequest(
        authRequest("/shares/demo", {
          method: "PATCH",
          body: JSON.stringify({ rotateToken: true }),
        }),
        env,
        NOW_MS,
      );
      const v5 = (await p5.json()) as ShareAdminView;
      expect(v5.token).not.toBe(v4.token);
      expect(v5.token).toMatch(/^[2-9A-HJ-NP-Za-km-z]{12}$/);

      // 不支持的方法返回 404
      const unsupportedMethod = await handleAdminRequest(
        authRequest("/shares/demo", { method: "PUT" }),
        env,
        NOW_MS,
      );
      expect(unsupportedMethod.status).toBe(404);

      // DELETE 清理 R2 与 KV
      const del = await handleAdminRequest(
        authRequest("/shares/demo", { method: "DELETE" }),
        env,
        NOW_MS,
      );
      expect(del.status).toBe(200);
      expect(await del.json()).toEqual({ ok: true, slug: "demo", deletedFiles: 1 });

      // 未知路径返回 404
      const unknown = await handleAdminRequest(authRequest("/unknown"), env, NOW_MS);
      expect(unknown.status).toBe(404);
    });

    it("兼容旧记录 visits 回退、独立计数键更新、损坏值容错及 DELETE 清理 visits:<slug>", async () => {
      const { env, kvMap } = createTestEnv();
      const store = new ShareStore(env.SHARES_KV);

      // 构造仅有旧 ShareRecord.visits=10、尚未生成 visits:legacy 的记录
      await store.put({
        slug: "legacy",
        activeRev: "r_1",
        mode: "public",
        encryptedToken: "",
        expiresAt: null,
        enabled: true,
        spa: false,
        visits: 10,
        createdAt: "2026-06-01T00:00:00.000Z",
        updatedAt: "2026-06-01T00:00:00.000Z",
      });

      // 未迁移前，GET /shares 与 GET /shares/:slug 均回退返回 record.visits=10
      const listBefore = (await (
        await handleAdminRequest(authRequest("/shares"), env, NOW_MS)
      ).json()) as { items: ShareAdminView[] };
      expect(listBefore.items[0].visits).toBe(10);

      const detailBefore = (await (
        await handleAdminRequest(authRequest("/shares/legacy"), env, NOW_MS)
      ).json()) as ShareAdminView;
      expect(detailBefore.visits).toBe(10);

      // 模拟访问递增：从旧 visits=10 递增写入 visits:legacy="11"
      await store.incrementVisits("legacy", 10);
      expect(kvMap.get("visits:legacy")).toBe("11");
      expect((await store.get("legacy"))?.visits).toBe(10);

      // GET /shares 与 GET /shares/:slug 均返回更新后的 11
      const listAfter = (await (
        await handleAdminRequest(authRequest("/shares"), env, NOW_MS)
      ).json()) as { items: ShareAdminView[] };
      expect(listAfter.items[0].visits).toBe(11);

      const detailAfter = (await (
        await handleAdminRequest(authRequest("/shares/legacy"), env, NOW_MS)
      ).json()) as ShareAdminView;
      expect(detailAfter.visits).toBe(11);

      // PATCH / revoke / commit 均透出独立计数键的最新 visits
      const patched = (await (
        await handleAdminRequest(
          authRequest("/shares/legacy", {
            method: "PATCH",
            body: JSON.stringify({ spa: true }),
          }),
          env,
          NOW_MS + 1000,
        )
      ).json()) as ShareAdminView;
      expect(patched.visits).toBe(11);

      const revoked = (await (
        await handleAdminRequest(
          authRequest("/shares/legacy/revoke", { method: "POST" }),
          env,
          NOW_MS + 2000,
        )
      ).json()) as ShareAdminView;
      expect(revoked.enabled).toBe(false);
      expect(revoked.visits).toBe(11);

      const recommitted = (await (
        await handleAdminRequest(
          authRequest("/shares/legacy/commit", {
            method: "POST",
            body: JSON.stringify({ rev: "r_2" }),
          }),
          env,
          NOW_MS + 3000,
        )
      ).json()) as ShareAdminView;
      expect(recommitted.visits).toBe(11);

      // 损坏的 visits:legacy 值回退到 record.visits=10 且不报错
      kvMap.set("visits:legacy", "NaN");
      const corruptDetail = (await (
        await handleAdminRequest(authRequest("/shares/legacy"), env, NOW_MS + 4000)
      ).json()) as ShareAdminView;
      expect(corruptDetail.visits).toBe(10);

      // DELETE 同时删除 share:legacy 与 visits:legacy，重用 slug 时计数归零
      const delRes = await handleAdminRequest(
        authRequest("/shares/legacy", { method: "DELETE" }),
        env,
        NOW_MS + 5000,
      );
      expect(delRes.status).toBe(200);
      expect(kvMap.has("share:legacy")).toBe(false);
      expect(kvMap.has("visits:legacy")).toBe(false);

      const recreated = (await (
        await handleAdminRequest(
          authRequest("/shares/legacy/commit", {
            method: "POST",
            body: JSON.stringify({ rev: "r_1", mode: "public" }),
          }),
          env,
          NOW_MS + 6000,
        )
      ).json()) as ShareAdminView;
      expect(recreated.visits).toBe(0);
    });
  });

  describe("手动清理 POST /cleanup", () => {
    it("未鉴权返回 401，Cookie 跨站返回 403 且不触发清理，鉴权通过返回精确清理统计", async () => {
      const { env, kvMap, r2Map } = createTestEnv();
      const store = new ShareStore(env.SHARES_KV);

      // 准备一个已超过 7 天过期宽限期的分享 + 一个有效分享 + 一个旧版本孤儿对象
      await store.put({
        slug: "expired-old",
        activeRev: "r_1",
        mode: "public",
        encryptedToken: "",
        expiresAt: new Date(NOW_MS - DEFAULT_EXPIRED_GRACE_MS - 1_000).toISOString(),
        enabled: true,
        spa: false,
        visits: 3,
        createdAt: "2026-05-01T00:00:00.000Z",
        updatedAt: "2026-05-01T00:00:00.000Z",
      });
      await env.SHARES_KV.put("visits:expired-old", "5");
      await env.ASSETS_R2.put("releases/expired-old/r_1/index.html", "<h1>exp</h1>");
      await env.ASSETS_R2.put("releases/expired-old/r_1/app.js", "exp()");

      await store.put({
        slug: "active-keep",
        activeRev: "r_2",
        mode: "token",
        encryptedToken: await encryptToken("tok", ADMIN_SECRET),
        expiresAt: null,
        enabled: true,
        spa: false,
        visits: 0,
        createdAt: "2026-05-01T00:00:00.000Z",
        updatedAt: "2026-05-01T00:00:00.000Z",
      });
      await env.ASSETS_R2.put("releases/active-keep/r_2/index.html", "<h1>keep</h1>");
      await env.ASSETS_R2.put("releases/active-keep/r_1/old.js", "old()");

      // 1. 未鉴权 -> 401
      const unauthRes = await handleAdminRequest(
        new Request(`${ORIGIN}/api/cleanup`, { method: "POST" }),
        env,
        NOW_MS,
      );
      expect(unauthRes.status).toBe(401);

      // 2. Cookie 鉴权跨站 -> 403 且数据原封不动
      const cookie = await loginAndGetCookie(env, NOW_MS);
      const csrfRes = await handleAdminRequest(
        cookieRequest("/cleanup", cookie, {
          method: "POST",
          headers: { Origin: "https://evil.example", "Sec-Fetch-Site": "cross-site" },
        }),
        env,
        NOW_MS,
      );
      expect(csrfRes.status).toBe(403);
      expect(await csrfRes.json()).toEqual({
        error: "forbidden",
        message: "Cross-origin request rejected.",
      });
      expect(kvMap.has("share:expired-old")).toBe(true);
      expect(r2Map.size).toBe(4);

      // 3. 非 POST 方法（GET /api/cleanup）-> 404
      const getRes = await handleAdminRequest(
        authRequest("/cleanup", { method: "GET" }),
        env,
        NOW_MS,
      );
      expect(getRes.status).toBe(404);

      // 4. Bearer 鉴权通过 -> 200 并返回精确统计
      const okRes = await handleAdminRequest(
        authRequest("/cleanup", { method: "POST" }),
        env,
        NOW_MS,
      );
      expect(okRes.status).toBe(200);
      expect(await okRes.json()).toEqual({
        ok: true,
        deletedExpiredShares: 1,
        deletedExpiredObjects: 2,
        deletedOrphanObjects: 1,
      });

      expect(kvMap.has("share:expired-old")).toBe(false);
      expect(kvMap.has("visits:expired-old")).toBe(false);
      expect(kvMap.has("share:active-keep")).toBe(true);
      expect(Array.from(r2Map.keys())).toEqual(["releases/active-keep/r_2/index.html"]);

      // 5. Cookie 同源鉴权也可正常调用（此时无待清理对象）
      const cookieOkRes = await handleAdminRequest(
        cookieRequest("/cleanup", cookie, {
          method: "POST",
          headers: { Origin: ORIGIN, "Sec-Fetch-Site": "same-origin" },
        }),
        env,
        NOW_MS,
      );
      expect(cookieOkRes.status).toBe(200);
      expect(await cookieOkRes.json()).toEqual({
        ok: true,
        deletedExpiredShares: 0,
        deletedExpiredObjects: 0,
        deletedOrphanObjects: 0,
      });
    });
  });

  describe("SHARE_ORIGIN handling", () => {
    const ADMIN_ORIGIN = "https://admin.share.example.com";

    function adminOriginAuthRequest(path: string, init: RequestInit = {}): Request {
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${ADMIN_TOKEN}`);
      return new Request(`${ADMIN_ORIGIN}/api${path}`, { ...init, headers });
    }

    it("builds shareUrl from SHARE_ORIGIN (stripping whitespace and trailing slashes) across all share endpoints", async () => {
      const { env } = createTestEnv();
      env.SHARE_ORIGIN = "  https://share.example.com///  ";

      // POST /api/shares/:slug/commit (token mode)
      const commitRes = await handleAdminRequest(
        adminOriginAuthRequest("/shares/demo/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "r_1", mode: "token", token: "tok-iso" }),
        }),
        env,
        NOW_MS,
      );
      expect(commitRes.status).toBe(200);
      const committed = (await commitRes.json()) as ShareAdminView;
      expect(committed.shareUrl).toBe("https://share.example.com/demo/?token=tok-iso");

      // POST /api/shares/:slug/commit (public mode)
      const pubCommitRes = await handleAdminRequest(
        adminOriginAuthRequest("/shares/pub-demo/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "r_1", mode: "public" }),
        }),
        env,
        NOW_MS,
      );
      expect(pubCommitRes.status).toBe(200);
      const pubCommitted = (await pubCommitRes.json()) as ShareAdminView;
      expect(pubCommitted.shareUrl).toBe("https://share.example.com/pub-demo/");

      // GET /api/shares
      const listRes = await handleAdminRequest(adminOriginAuthRequest("/shares"), env, NOW_MS);
      expect(listRes.status).toBe(200);
      const listData = (await listRes.json()) as { items: ShareAdminView[] };
      const bySlug = new Map(listData.items.map((item) => [item.slug, item]));
      expect(bySlug.get("demo")?.shareUrl).toBe("https://share.example.com/demo/?token=tok-iso");
      expect(bySlug.get("pub-demo")?.shareUrl).toBe("https://share.example.com/pub-demo/");

      // GET /api/shares/:slug
      const detailRes = await handleAdminRequest(
        adminOriginAuthRequest("/shares/demo"),
        env,
        NOW_MS,
      );
      expect(detailRes.status).toBe(200);
      expect(((await detailRes.json()) as ShareAdminView).shareUrl).toBe(
        "https://share.example.com/demo/?token=tok-iso",
      );

      // PATCH /api/shares/:slug
      const patchRes = await handleAdminRequest(
        adminOriginAuthRequest("/shares/demo", {
          method: "PATCH",
          body: JSON.stringify({ token: "tok-updated" }),
        }),
        env,
        NOW_MS + 1000,
      );
      expect(patchRes.status).toBe(200);
      expect(((await patchRes.json()) as ShareAdminView).shareUrl).toBe(
        "https://share.example.com/demo/?token=tok-updated",
      );

      // POST /api/shares/:slug/revoke
      const revokeRes = await handleAdminRequest(
        adminOriginAuthRequest("/shares/demo/revoke", { method: "POST" }),
        env,
        NOW_MS + 2000,
      );
      expect(revokeRes.status).toBe(200);
      const revoked = (await revokeRes.json()) as ShareAdminView;
      expect(revoked.enabled).toBe(false);
      expect(revoked.shareUrl).toBe("https://share.example.com/demo/?token=tok-updated");
    });

    it("falls back to request origin when SHARE_ORIGIN is omitted, empty, whitespace-only, or slash-only", async () => {
      await Promise.all(
        [undefined, "", "   ", "///"].map(async (shareOrigin) => {
          const { env } = createTestEnv();
          env.SHARE_ORIGIN = shareOrigin;

          const commitRes = await handleAdminRequest(
            adminOriginAuthRequest("/shares/fallback/commit", {
              method: "POST",
              body: JSON.stringify({ rev: "r_1", mode: "token", token: "tok-fb" }),
            }),
            env,
            NOW_MS,
          );
          expect(commitRes.status).toBe(200);
          expect(((await commitRes.json()) as ShareAdminView).shareUrl).toBe(
            `${ADMIN_ORIGIN}/fallback/?token=tok-fb`,
          );

          const listRes = await handleAdminRequest(adminOriginAuthRequest("/shares"), env, NOW_MS);
          const listData = (await listRes.json()) as { items: ShareAdminView[] };
          expect(listData.items[0].shareUrl).toBe(`${ADMIN_ORIGIN}/fallback/?token=tok-fb`);

          const detailRes = await handleAdminRequest(
            adminOriginAuthRequest("/shares/fallback"),
            env,
            NOW_MS,
          );
          expect(((await detailRes.json()) as ShareAdminView).shareUrl).toBe(
            `${ADMIN_ORIGIN}/fallback/?token=tok-fb`,
          );

          const patchRes = await handleAdminRequest(
            adminOriginAuthRequest("/shares/fallback", {
              method: "PATCH",
              body: JSON.stringify({ spa: true }),
            }),
            env,
            NOW_MS + 1000,
          );
          expect(((await patchRes.json()) as ShareAdminView).shareUrl).toBe(
            `${ADMIN_ORIGIN}/fallback/?token=tok-fb`,
          );

          const revokeRes = await handleAdminRequest(
            adminOriginAuthRequest("/shares/fallback/revoke", { method: "POST" }),
            env,
            NOW_MS + 2000,
          );
          expect(((await revokeRes.json()) as ShareAdminView).shareUrl).toBe(
            `${ADMIN_ORIGIN}/fallback/?token=tok-fb`,
          );
        }),
      );
    });

    it("enforces same-origin CSRF against the admin request origin, not SHARE_ORIGIN", async () => {
      const { env } = createTestEnv();
      env.SHARE_ORIGIN = ORIGIN;

      // Cross-origin login from SHARE_ORIGIN to ADMIN_ORIGIN must be rejected with 403
      const crossOriginLogin = await handleAdminRequest(
        new Request(`${ADMIN_ORIGIN}/api/auth/login`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Origin: ORIGIN,
            "Sec-Fetch-Site": "same-site",
          },
          body: JSON.stringify({ token: ADMIN_TOKEN }),
        }),
        env,
        NOW_MS,
      );
      expect(crossOriginLogin.status).toBe(403);
      expect(crossOriginLogin.headers.get("Set-Cookie")).toBeNull();

      // Same-origin login on ADMIN_ORIGIN succeeds
      const loginRes = await handleAdminRequest(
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
      const cookie = (loginRes.headers.get("Set-Cookie") ?? "").split(";")[0];

      // Seed a share and verify cookie-authenticated mutation from SHARE_ORIGIN is rejected with 403
      await handleAdminRequest(
        adminOriginAuthRequest("/shares/csrf-iso/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "r_1", mode: "public" }),
        }),
        env,
        NOW_MS,
      );

      const crossOriginRevoke = await handleAdminRequest(
        new Request(`${ADMIN_ORIGIN}/api/shares/csrf-iso/revoke`, {
          method: "POST",
          headers: {
            Cookie: cookie,
            Origin: ORIGIN,
            "Sec-Fetch-Site": "same-site",
          },
        }),
        env,
        NOW_MS + 1000,
      );
      expect(crossOriginRevoke.status).toBe(403);
    });
  });

  describe("opt-in indexable validation and persistence", () => {
    it("POST /shares/:slug/commit validates indexable type and public-only constraint", async () => {
      const { env, kvMap } = createTestEnv();

      // Rejects non-boolean indexable values
      for (const badValue of ["true", 1, null, {}]) {
        // eslint-disable-next-line no-await-in-loop -- Sequentially verify invalid payloads
        const res = await handleAdminRequest(
          authRequest("/shares/bad-idx/commit", {
            method: "POST",
            body: JSON.stringify({ rev: "r_1", mode: "public", indexable: badValue }),
          }),
          env,
          NOW_MS,
        );
        expect(res.status).toBe(400);
        // eslint-disable-next-line no-await-in-loop -- Inspect error body
        expect(await res.json()).toEqual({
          error: "invalid_indexable",
          message: "indexable must be a boolean",
        });
      }

      // Rejects indexable: true for token, password, and omitted (defaults to token) modes
      for (const mode of ["token", "password", undefined] as const) {
        // eslint-disable-next-line no-await-in-loop -- Sequentially verify non-public rejections
        const res = await handleAdminRequest(
          authRequest("/shares/non-pub-idx/commit", {
            method: "POST",
            body: JSON.stringify({ rev: "r_1", mode, indexable: true }),
          }),
          env,
          NOW_MS,
        );
        expect(res.status).toBe(400);
        // eslint-disable-next-line no-await-in-loop -- Inspect error body
        expect(await res.json()).toEqual({
          error: "invalid_indexable",
          message: "indexable is only allowed for public shares",
        });
      }
      expect(kvMap.has("share:non-pub-idx")).toBe(false);

      // Accepts public + indexable: true
      const createdRes = await handleAdminRequest(
        authRequest("/shares/pub-idx/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "r_1", mode: "public", indexable: true }),
        }),
        env,
        NOW_MS,
      );
      expect(createdRes.status).toBe(200);
      const created = (await createdRes.json()) as ShareAdminView;
      expect(created.mode).toBe("public");
      expect(created.indexable).toBe(true);

      // Re-deploying public share without specifying indexable preserves existing.indexable
      const redeployKeep = await handleAdminRequest(
        authRequest("/shares/pub-idx/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "r_2" }),
        }),
        env,
        NOW_MS + 1000,
      );
      expect(redeployKeep.status).toBe(200);
      expect(((await redeployKeep.json()) as ShareAdminView).indexable).toBe(true);

      // Re-deploying public share with explicit indexable: false disables it
      const redeployDisable = await handleAdminRequest(
        authRequest("/shares/pub-idx/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "r_3", mode: "public", indexable: false }),
        }),
        env,
        NOW_MS + 2000,
      );
      expect(redeployDisable.status).toBe(200);
      expect(((await redeployDisable.json()) as ShareAdminView).indexable).toBe(false);

      // Re-enable then switch to token/password -> indexable resets to false
      await handleAdminRequest(
        authRequest("/shares/pub-idx/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "r_4", mode: "public", indexable: true }),
        }),
        env,
        NOW_MS + 3000,
      );

      const toToken = await handleAdminRequest(
        authRequest("/shares/pub-idx/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "r_5", mode: "token" }),
        }),
        env,
        NOW_MS + 4000,
      );
      expect(toToken.status).toBe(200);
      expect(((await toToken.json()) as ShareAdminView).indexable).toBe(false);
      expect(JSON.parse(kvMap.get("share:pub-idx")!).indexable).toBe(false);
    });

    it("PATCH /shares/:slug validates indexable without mutating KV, toggles on public, resets on non-public, and defaults legacy records to false", async () => {
      const { env, kvMap } = createTestEnv();

      // Seed a legacy KV record without the indexable property
      const store = new ShareStore(env.SHARES_KV);
      await store.put({
        slug: "legacy-pub",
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

      const legacyGet = await handleAdminRequest(authRequest("/shares/legacy-pub"), env, NOW_MS);
      expect(legacyGet.status).toBe(200);
      expect(((await legacyGet.json()) as ShareAdminView).indexable).toBe(false);

      // Rejects non-boolean indexable without mutating KV
      const beforeBadType = kvMap.get("share:legacy-pub");
      const badType = await handleAdminRequest(
        authRequest("/shares/legacy-pub", {
          method: "PATCH",
          body: JSON.stringify({ indexable: "yes" }),
        }),
        env,
        NOW_MS + 1000,
      );
      expect(badType.status).toBe(400);
      expect(await badType.json()).toEqual({
        error: "invalid_indexable",
        message: "indexable must be a boolean",
      });
      expect(kvMap.get("share:legacy-pub")).toBe(beforeBadType);

      // Rejects indexable: true alongside mode: "token" without mutating KV
      const badCombo = await handleAdminRequest(
        authRequest("/shares/legacy-pub", {
          method: "PATCH",
          body: JSON.stringify({ mode: "token", indexable: true }),
        }),
        env,
        NOW_MS + 2000,
      );
      expect(badCombo.status).toBe(400);
      expect(await badCombo.json()).toEqual({
        error: "invalid_indexable",
        message: "indexable is only allowed for public shares",
      });
      expect(kvMap.get("share:legacy-pub")).toBe(beforeBadType);

      // Toggle indexable true -> false -> true on public share
      const enableIdx = await handleAdminRequest(
        authRequest("/shares/legacy-pub", {
          method: "PATCH",
          body: JSON.stringify({ indexable: true }),
        }),
        env,
        NOW_MS + 3000,
      );
      expect(enableIdx.status).toBe(200);
      expect(((await enableIdx.json()) as ShareAdminView).indexable).toBe(true);

      const disableIdx = await handleAdminRequest(
        authRequest("/shares/legacy-pub", {
          method: "PATCH",
          body: JSON.stringify({ indexable: false }),
        }),
        env,
        NOW_MS + 4000,
      );
      expect(disableIdx.status).toBe(200);
      expect(((await disableIdx.json()) as ShareAdminView).indexable).toBe(false);

      // Re-enable indexable then switch to password -> indexable resets to false
      await handleAdminRequest(
        authRequest("/shares/legacy-pub", {
          method: "PATCH",
          body: JSON.stringify({ indexable: true }),
        }),
        env,
        NOW_MS + 5000,
      );
      const switchToPassword = await handleAdminRequest(
        authRequest("/shares/legacy-pub", {
          method: "PATCH",
          body: JSON.stringify({ mode: "password", token: "secret-pass" }),
        }),
        env,
        NOW_MS + 6000,
      );
      expect(switchToPassword.status).toBe(200);
      const pwView = (await switchToPassword.json()) as ShareAdminView;
      expect(pwView.mode).toBe("password");
      expect(pwView.indexable).toBe(false);
      expect(JSON.parse(kvMap.get("share:legacy-pub")!).indexable).toBe(false);

      // Rejects indexable: true on existing non-public share without mutating KV
      const beforeNonPub = kvMap.get("share:legacy-pub");
      const rejectNonPub = await handleAdminRequest(
        authRequest("/shares/legacy-pub", {
          method: "PATCH",
          body: JSON.stringify({ indexable: true }),
        }),
        env,
        NOW_MS + 7000,
      );
      expect(rejectNonPub.status).toBe(400);
      expect(await rejectNonPub.json()).toEqual({
        error: "invalid_indexable",
        message: "indexable is only allowed for public shares",
      });
      expect(kvMap.get("share:legacy-pub")).toBe(beforeNonPub);

      // Switching back to public + indexable: true in one PATCH succeeds
      const backToPublicIdx = await handleAdminRequest(
        authRequest("/shares/legacy-pub", {
          method: "PATCH",
          body: JSON.stringify({ mode: "public", indexable: true }),
        }),
        env,
        NOW_MS + 8000,
      );
      expect(backToPublicIdx.status).toBe(200);
      const backView = (await backToPublicIdx.json()) as ShareAdminView;
      expect(backView.mode).toBe("public");
      expect(backView.indexable).toBe(true);
    });
  });

  describe("share descriptions and short tokens", () => {
    const SHORT_TOKEN_RE = /^[2-9A-HJ-NP-Za-km-z]{12}$/;

    it("POST /shares/:slug/commit persists normalized description, preserves on omit, clears on empty, rejects invalid input, and generates 12-char tokens", async () => {
      const { env, kvMap } = createTestEnv();

      // Reject non-string and >200-char descriptions without writing to KV
      for (const badDesc of [123, null, {}, true, "x".repeat(201)]) {
        // eslint-disable-next-line no-await-in-loop -- Sequentially verify invalid descriptions
        const res = await handleAdminRequest(
          authRequest("/shares/desc-demo/commit", {
            method: "POST",
            body: JSON.stringify({ rev: "r_1", description: badDesc }),
          }),
          env,
          NOW_MS,
        );
        expect(res.status).toBe(400);
        // eslint-disable-next-line no-await-in-loop -- Inspect error payload
        const body = (await res.json()) as { error: string; message: string };
        expect(body.error).toBe("invalid_description");
      }
      expect(kvMap.has("share:desc-demo")).toBe(false);

      // Commit with raw whitespace/newlines normalizes description and issues a 12-char unambiguous token
      const createdRes = await handleAdminRequest(
        authRequest("/shares/desc-demo/commit", {
          method: "POST",
          body: JSON.stringify({
            rev: "r_1",
            description: "  Q4 growth\r\n\treport for leadership  ",
          }),
        }),
        env,
        NOW_MS,
      );
      expect(createdRes.status).toBe(200);
      const created = (await createdRes.json()) as ShareAdminView;
      expect(created.description).toBe("Q4 growth report for leadership");
      expect(created.token).toMatch(SHORT_TOKEN_RE);

      // Re-commit omitting description preserves existing description
      const keepRes = await handleAdminRequest(
        authRequest("/shares/desc-demo/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "r_2" }),
        }),
        env,
        NOW_MS + 1000,
      );
      expect(keepRes.status).toBe(200);
      const kept = (await keepRes.json()) as ShareAdminView;
      expect(kept.description).toBe("Q4 growth report for leadership");
      expect(kept.token).toBe(created.token);

      // Re-commit with empty string clears description and rotateToken produces a new 12-char token
      const clearRes = await handleAdminRequest(
        authRequest("/shares/desc-demo/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "r_3", description: "", rotateToken: true }),
        }),
        env,
        NOW_MS + 2000,
      );
      expect(clearRes.status).toBe(200);
      const cleared = (await clearRes.json()) as ShareAdminView;
      expect(cleared.description).toBe("");
      expect(cleared.token).toMatch(SHORT_TOKEN_RE);
      expect(cleared.token).not.toBe(created.token);
    });

    it("PATCH /shares/:slug updates/clears description, rejects invalid input without mutating KV, and rotates to a 12-char token", async () => {
      const { env, kvMap } = createTestEnv();

      await handleAdminRequest(
        authRequest("/shares/patch-desc/commit", {
          method: "POST",
          body: JSON.stringify({ rev: "r_1", description: "Initial note" }),
        }),
        env,
        NOW_MS,
      );

      // Invalid description returns 400 invalid_description and leaves KV intact
      const snapshotBefore = kvMap.get("share:patch-desc");
      for (const badDesc of [42, null, "y".repeat(201)]) {
        // eslint-disable-next-line no-await-in-loop -- Sequentially verify PATCH validation errors
        const badRes = await handleAdminRequest(
          authRequest("/shares/patch-desc", {
            method: "PATCH",
            body: JSON.stringify({ description: badDesc }),
          }),
          env,
          NOW_MS + 500,
        );
        expect(badRes.status).toBe(400);
        // eslint-disable-next-line no-await-in-loop -- Inspect error payload
        expect(((await badRes.json()) as { error: string }).error).toBe("invalid_description");
      }
      expect(kvMap.get("share:patch-desc")).toBe(snapshotBefore);

      // PATCH updates and normalizes description + rotates token
      const updateRes = await handleAdminRequest(
        authRequest("/shares/patch-desc", {
          method: "PATCH",
          body: JSON.stringify({ description: "\tUpdated\n  note  ", rotateToken: true }),
        }),
        env,
        NOW_MS + 1000,
      );
      expect(updateRes.status).toBe(200);
      const updated = (await updateRes.json()) as ShareAdminView;
      expect(updated.description).toBe("Updated   note");
      expect(updated.token).toMatch(SHORT_TOKEN_RE);

      // PATCH clearing description via ""
      const clearRes = await handleAdminRequest(
        authRequest("/shares/patch-desc", {
          method: "PATCH",
          body: JSON.stringify({ description: "" }),
        }),
        env,
        NOW_MS + 2000,
      );
      expect(clearRes.status).toBe(200);
      expect(((await clearRes.json()) as ShareAdminView).description).toBe("");
    });

    it("returns description as empty string for legacy KV records lacking the field", async () => {
      const { env } = createTestEnv();
      const store = new ShareStore(env.SHARES_KV);

      await store.put({
        slug: "legacy-no-desc",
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

      const getRes = await handleAdminRequest(authRequest("/shares/legacy-no-desc"), env, NOW_MS);
      expect(getRes.status).toBe(200);
      expect(((await getRes.json()) as ShareAdminView).description).toBe("");

      const listRes = await handleAdminRequest(authRequest("/shares"), env, NOW_MS);
      expect(listRes.status).toBe(200);
      const listed = (await listRes.json()) as { items: ShareAdminView[] };
      expect(listed.items[0].description).toBe("");
    });

    it("never leaks share descriptions in visitor responses (gate HTML, served HTML, /robots.txt, /llms.txt)", async () => {
      const { env } = createTestEnv();
      const privateNote = "INTERNAL-ONLY-PASSWORD-NOTE-52";
      const publicNote = "INTERNAL-ONLY-PUBLIC-NOTE-52";

      // Seed password share with internal description
      await env.ASSETS_R2.put("releases/priv-note/r_1/index.html", "<h1>Private Content</h1>", {
        httpMetadata: { contentType: "text/html; charset=utf-8" },
      });
      await handleAdminRequest(
        authRequest("/shares/priv-note/commit", {
          method: "POST",
          body: JSON.stringify({
            rev: "r_1",
            mode: "password",
            token: "secret-pass",
            description: privateNote,
          }),
        }),
        env,
        NOW_MS,
      );

      // Seed indexable public share with internal description and llms.txt
      await env.ASSETS_R2.put("releases/pub-note/r_1/index.html", "<h1>Public Content</h1>", {
        httpMetadata: { contentType: "text/html; charset=utf-8" },
      });
      await env.ASSETS_R2.put("releases/pub-note/r_1/llms.txt", "# Public Docs\n", {
        httpMetadata: { contentType: "text/plain; charset=utf-8" },
      });
      await handleAdminRequest(
        authRequest("/shares/pub-note/commit", {
          method: "POST",
          body: JSON.stringify({
            rev: "r_1",
            mode: "public",
            indexable: true,
            description: publicNote,
          }),
        }),
        env,
        NOW_MS,
      );

      // 1. Unauthenticated share gate HTML must not leak description
      const gateRes = await handleFetch(new Request(`${ORIGIN}/priv-note/`), env, NOW_MS);
      expect(gateRes.status).toBe(401);
      const gateHtml = await gateRes.text();
      expect(gateHtml).not.toContain(privateNote);

      // 2. Failed unlock gate HTML must not leak description
      const badForm = new FormData();
      badForm.set("token", "wrong");
      const badUnlockRes = await handleFetch(
        new Request(`${ORIGIN}/priv-note/_unlock`, { method: "POST", body: badForm }),
        env,
        NOW_MS,
      );
      expect(badUnlockRes.status).toBe(401);
      expect(await badUnlockRes.text()).not.toContain(privateNote);

      // 3. Unlocked served HTML must not leak description
      const okForm = new FormData();
      okForm.set("token", "secret-pass");
      const okUnlockRes = await handleFetch(
        new Request(`${ORIGIN}/priv-note/_unlock`, { method: "POST", body: okForm }),
        env,
        NOW_MS,
      );
      expect(okUnlockRes.status).toBe(302);
      const cookie = (okUnlockRes.headers.get("Set-Cookie") ?? "").split(";")[0];
      const servedPriv = await handleFetch(
        new Request(`${ORIGIN}/priv-note/`, { headers: { Cookie: cookie } }),
        env,
        NOW_MS,
      );
      expect(servedPriv.status).toBe(200);
      expect(await servedPriv.text()).not.toContain(privateNote);

      // 4. Public served HTML must not leak description
      const servedPub = await handleFetch(new Request(`${ORIGIN}/pub-note/`), env, NOW_MS);
      expect(servedPub.status).toBe(200);
      expect(await servedPub.text()).not.toContain(publicNote);

      // 5. /robots.txt must not leak either description
      const robotsRes = await handleFetch(new Request(`${ORIGIN}/robots.txt`), env, NOW_MS);
      expect(robotsRes.status).toBe(200);
      const robotsText = await robotsRes.text();
      expect(robotsText).toContain("Allow: /pub-note/");
      expect(robotsText).not.toContain(privateNote);
      expect(robotsText).not.toContain(publicNote);

      // 6. /llms.txt must not leak either description
      const llmsRes = await handleFetch(new Request(`${ORIGIN}/llms.txt`), env, NOW_MS);
      expect(llmsRes.status).toBe(200);
      const llmsText = await llmsRes.text();
      expect(llmsText).toContain("/pub-note/");
      expect(llmsText).not.toContain(privateNote);
      expect(llmsText).not.toContain(publicNote);
    });
  });

  describe("version metadata & DISABLE_UPDATE_CHECK", () => {
    it("exposes workerVersion and updateCheckDisabled on GET /api/meta and GET /api/shares only when authenticated", async () => {
      const { env } = createTestEnv();

      expect(isUpdateCheckDisabled({})).toBe(false);
      expect(isUpdateCheckDisabled({ DISABLE_UPDATE_CHECK: "true" })).toBe(true);
      expect(isUpdateCheckDisabled({ DISABLE_UPDATE_CHECK: " 1 " })).toBe(true);
      expect(isUpdateCheckDisabled({ DISABLE_UPDATE_CHECK: "false" })).toBe(false);

      // Unauthenticated /api/meta is rejected
      const unauthRes = await handleAdminRequest(new Request(`${ORIGIN}/api/meta`), env, NOW_MS);
      expect(unauthRes.status).toBe(401);

      // Authenticated /api/meta returns workerVersion & updateCheckDisabled: false
      const metaRes = await handleAdminRequest(authRequest("/meta"), env, NOW_MS);
      expect(metaRes.status).toBe(200);
      expect(await metaRes.json()).toEqual({
        workerVersion: WORKER_VERSION,
        updateCheckDisabled: false,
      });

      // Opt-out via DISABLE_UPDATE_CHECK="true" reflects in both /api/meta and /api/shares
      env.DISABLE_UPDATE_CHECK = "true";
      const metaOptOut = await handleAdminRequest(authRequest("/meta"), env, NOW_MS);
      expect(await metaOptOut.json()).toEqual({
        workerVersion: WORKER_VERSION,
        updateCheckDisabled: true,
      });

      const listOptOut = await handleAdminRequest(authRequest("/shares"), env, NOW_MS);
      expect(await listOptOut.json()).toEqual({
        items: [],
        workerVersion: WORKER_VERSION,
        updateCheckDisabled: true,
      });
    });
  });
});
