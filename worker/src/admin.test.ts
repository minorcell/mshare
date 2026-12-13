import { describe, expect, it } from "vitest";
import { handleAdminRequest, type ShareAdminView } from "./admin.ts";
import { encryptToken } from "./crypto.ts";
import type { Env, KVStore, R2BucketLike, R2ObjectLike } from "./env.ts";
import { ShareStore } from "./share.ts";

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
        message: "请求过于频繁，请稍后再试",
      });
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
      expect(created.token).toMatch(/^[0-9a-f]{24}$/);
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
      expect(v4.token).toMatch(/^[0-9a-f]{24}$/);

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
});
