import { describe, expect, it } from "vitest";
import type { Env, KVStore, R2BucketLike, R2ObjectLike, RateLimiter } from "./env.ts";
import { handleFetch } from "./index.ts";
import { TURNSTILE_VERIFY_URL } from "./turnstile.ts";

const ADMIN_TOKEN = "e2e-admin-token-secret";
const ADMIN_SECRET = "e2e-admin-encryption-secret";
const TURNSTILE_SITE_KEY = "0x4AAAAAAA_e2e_site_key";
const TURNSTILE_SECRET_KEY = "0x4AAAAAAA_e2e_secret_key";
const ORIGIN = "https://share.example.com";
const NOW_MS = Date.parse("2026-12-12T00:00:00.000Z");

/**
 * 内存有状态限流夹具：模拟 Cloudflare Workers ratelimits Binding 按 key 计数。
 */
function createRateLimiterFixture(limit: number): RateLimiter {
  const counts = new Map<string, number>();
  return {
    async limit({ key }) {
      const next = (counts.get(key) ?? 0) + 1;
      counts.set(key, next);
      return { success: next <= limit };
    },
  };
}

/**
 * 有状态 Turnstile siteverify 夹具：
 * - 校验 secret
 * - 强制 token 一次性使用（重放同一 token 返回 timeout-or-duplicate）
 * - 返回对应的 action 与 hostname
 */
function createTurnstileSiteverifyFixture(expectedSecret: string) {
  const issuedTokens = new Map<string, { action: string; hostname: string; used: boolean }>();

  function issueToken(token: string, action = "unlock", hostname = "share.example.com") {
    issuedTokens.set(token, { action, hostname, used: false });
  }

  const fetchFn: typeof fetch = async (input, init) => {
    expect(String(input)).toBe(TURNSTILE_VERIFY_URL);
    const params = init?.body as URLSearchParams;
    const secret = params.get("secret");
    const responseToken = params.get("response") ?? "";

    if (secret !== expectedSecret) {
      return new Response(
        JSON.stringify({ success: false, "error-codes": ["invalid-input-secret"] }),
        { status: 200 },
      );
    }

    const record = issuedTokens.get(responseToken);
    if (!record) {
      return new Response(
        JSON.stringify({ success: false, "error-codes": ["invalid-input-response"] }),
        { status: 200 },
      );
    }
    if (record.used) {
      return new Response(
        JSON.stringify({ success: false, "error-codes": ["timeout-or-duplicate"] }),
        { status: 200 },
      );
    }

    record.used = true;
    return new Response(
      JSON.stringify({
        success: true,
        action: record.action,
        hostname: record.hostname,
      }),
      { status: 200 },
    );
  };

  return { issueToken, fetchFn };
}

/** 构造完整有状态 E2E Worker 环境夹具 */
function createE2eEnv(limits: { unlock: number; apiAuth: number; miss: number }): Env {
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

  return {
    SHARES_KV,
    ASSETS_R2,
    ADMIN_TOKEN,
    ADMIN_SECRET,
    UNLOCK_RATE_LIMITER: createRateLimiterFixture(limits.unlock),
    API_AUTH_RATE_LIMITER: createRateLimiterFixture(limits.apiAuth),
    MISS_RATE_LIMITER: createRateLimiterFixture(limits.miss),
    TURNSTILE_SITE_KEY,
    TURNSTILE_SECRET_KEY,
  };
}

describe("E2E 双层防护全链路夹具测试（ratelimits + Turnstile）", () => {
  it("完整闭环：多文件发布不被限流 -> 口令页内嵌 Turnstile -> 一次性凭证防重放 -> 解锁后大量子资源零误伤", async () => {
    const env = createE2eEnv({ unlock: 5, apiAuth: 3, miss: 3 });
    const turnstile = createTurnstileSiteverifyFixture(TURNSTILE_SECRET_KEY);
    const adminIp = "198.51.100.10";
    const visitorIp = "203.0.113.20";

    // 1. 合法管理员连续上传 25 个文件（远超 apiAuth=3），验证完全不被限流
    const fileNames = [
      "index.html",
      ...Array.from({ length: 24 }, (_, idx) => `assets/chunk-${idx}.js`),
    ];
    const uploadResponses = await Promise.all(
      fileNames.map((file) =>
        handleFetch(
          new Request(`${ORIGIN}/api/shares/e2e-app/revisions/r_1/files/${file}`, {
            method: "PUT",
            headers: {
              Authorization: `Bearer ${ADMIN_TOKEN}`,
              "CF-Connecting-IP": adminIp,
            },
            body: file === "index.html" ? "<h1>E2E App</h1>" : `console.log("${file}");`,
          }),
          env,
          NOW_MS,
          turnstile.fetchFn,
        ),
      ),
    );
    expect(uploadResponses.every((r) => r.status === 200)).toBe(true);

    // 2. 提交发布为 password 模式
    const commitRes = await handleFetch(
      new Request(`${ORIGIN}/api/shares/e2e-app/commit`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ADMIN_TOKEN}`,
          "Content-Type": "application/json",
          "CF-Connecting-IP": adminIp,
        },
        body: JSON.stringify({
          rev: "r_1",
          mode: "password",
          token: "s3cr3t-pass",
          ttl: "7d",
        }),
      }),
      env,
      NOW_MS,
      turnstile.fetchFn,
    );
    expect(commitRes.status).toBe(200);

    // 3. 未认证访客打开根入口：返回 401 口令页并内嵌 Turnstile；子资源直接 401
    const gatePage = await handleFetch(
      new Request(`${ORIGIN}/e2e-app/`, { headers: { "CF-Connecting-IP": visitorIp } }),
      env,
      NOW_MS,
      turnstile.fetchFn,
    );
    expect(gatePage.status).toBe(401);
    const gateHtml = await gatePage.text();
    expect(gateHtml).toContain("https://challenges.cloudflare.com/turnstile/v0/api.js");
    expect(gateHtml).toContain(`data-sitekey="${TURNSTILE_SITE_KEY}"`);

    const blockedAsset = await handleFetch(
      new Request(`${ORIGIN}/e2e-app/assets/chunk-0.js`, {
        headers: { "CF-Connecting-IP": visitorIp },
      }),
      env,
      NOW_MS,
      turnstile.fetchFn,
    );
    expect(blockedAsset.status).toBe(401);

    // 4. 机器脚本携带正确口令但无 Turnstile token -> 被 403 拦截
    const botForm = new FormData();
    botForm.set("token", "s3cr3t-pass");
    const botRes = await handleFetch(
      new Request(`${ORIGIN}/e2e-app/_unlock`, {
        method: "POST",
        headers: { "CF-Connecting-IP": visitorIp },
        body: botForm,
      }),
      env,
      NOW_MS,
      turnstile.fetchFn,
    );
    expect(botRes.status).toBe(403);
    expect(botRes.headers.get("Set-Cookie")).toBeNull();

    // 5. 人类提交有效 Turnstile token 但输错口令 -> 401；重放同一个 Turnstile token -> 403
    turnstile.issueToken("cf-tok-1");
    const wrongPassForm = new FormData();
    wrongPassForm.set("token", "wrong-pass");
    wrongPassForm.set("cf-turnstile-response", "cf-tok-1");
    const wrongPassRes = await handleFetch(
      new Request(`${ORIGIN}/e2e-app/_unlock`, {
        method: "POST",
        headers: { "CF-Connecting-IP": visitorIp },
        body: wrongPassForm,
      }),
      env,
      NOW_MS,
      turnstile.fetchFn,
    );
    expect(wrongPassRes.status).toBe(401);

    const replayForm = new FormData();
    replayForm.set("token", "s3cr3t-pass");
    replayForm.set("cf-turnstile-response", "cf-tok-1");
    const replayRes = await handleFetch(
      new Request(`${ORIGIN}/e2e-app/_unlock`, {
        method: "POST",
        headers: { "CF-Connecting-IP": visitorIp },
        body: replayForm,
      }),
      env,
      NOW_MS,
      turnstile.fetchFn,
    );
    expect(replayRes.status).toBe(403);

    // 6. 人类使用全新 Turnstile token + 正确口令 -> 302 并种下隔离 Cookie
    turnstile.issueToken("cf-tok-2");
    const okForm = new FormData();
    okForm.set("token", "s3cr3t-pass");
    okForm.set("cf-turnstile-response", "cf-tok-2");
    const unlockRes = await handleFetch(
      new Request(`${ORIGIN}/e2e-app/_unlock`, {
        method: "POST",
        headers: { "CF-Connecting-IP": visitorIp },
        body: okForm,
      }),
      env,
      NOW_MS,
      turnstile.fetchFn,
    );
    expect(unlockRes.status).toBe(302);
    const setCookie = unlockRes.headers.get("Set-Cookie") ?? "";
    const cookiePair = setCookie.split(";")[0];
    expect(cookiePair).toMatch(/^mshare_t_e2e_app=\d+\.[0-9a-f]{64}$/);
    expect(cookiePair).not.toContain("s3cr3t-pass");

    // 7. 携带 Cookie 连续加载首页 + 24 个静态子资源（远超 unlock=5），验证零误伤
    const assetResponses = await Promise.all(
      fileNames.map((file) =>
        handleFetch(
          new Request(`${ORIGIN}/e2e-app/${file}`, {
            headers: { Cookie: cookiePair, "CF-Connecting-IP": visitorIp },
          }),
          env,
          NOW_MS,
          turnstile.fetchFn,
        ),
      ),
    );
    expect(assetResponses.every((r) => r.status === 200)).toBe(true);

    // 8. 校验管理端视图中 visits 仅因 index.html 累加 1 次，24 个 JS 子资源不触发计数
    const detailRes = await handleFetch(
      new Request(`${ORIGIN}/api/shares/e2e-app`, {
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, "CF-Connecting-IP": adminIp },
      }),
      env,
      NOW_MS,
      turnstile.fetchFn,
    );
    expect(detailRes.status).toBe(200);
    const detail = (await detailRes.json()) as { visits: number };
    expect(detail.visits).toBe(1);
  });

  it("攻击模拟：解锁爆破、/api 鉴权爆破与 404 扫目录均触发 429，且互不干扰正常流量", async () => {
    const env = createE2eEnv({ unlock: 2, apiAuth: 2, miss: 2 });
    const turnstile = createTurnstileSiteverifyFixture(TURNSTILE_SECRET_KEY);

    // 先发布一个分享项
    await handleFetch(
      new Request(`${ORIGIN}/api/shares/target/commit`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${ADMIN_TOKEN}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ rev: "r_1", mode: "password", token: "ok" }),
      }),
      env,
      NOW_MS,
      turnstile.fetchFn,
    );

    // A. 同 IP 爆破 /target/_unlock：前 2 次 403，第 3 次触发 429；另一 IP 不受影响
    const attackerIp = "203.0.113.99";
    const unlockStatuses: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      const form = new FormData();
      form.set("token", "guess");
      // eslint-disable-next-line no-await-in-loop -- 需按顺序触发有状态限流计数器
      const res = await handleFetch(
        new Request(`${ORIGIN}/target/_unlock`, {
          method: "POST",
          headers: { "CF-Connecting-IP": attackerIp },
          body: form,
        }),
        env,
        NOW_MS,
        turnstile.fetchFn,
      );
      unlockStatuses.push(res.status);
    }
    expect(unlockStatuses).toEqual([403, 403, 429]);

    const otherIpForm = new FormData();
    otherIpForm.set("token", "guess");
    const otherIpRes = await handleFetch(
      new Request(`${ORIGIN}/target/_unlock`, {
        method: "POST",
        headers: { "CF-Connecting-IP": "203.0.113.100" },
        body: otherIpForm,
      }),
      env,
      NOW_MS,
      turnstile.fetchFn,
    );
    expect(otherIpRes.status).toBe(403);

    // B. 同 IP 爆破 /api/shares：前 2 次 401，第 3 次 429；同 IP 合法管理员请求仍返回 200
    const apiStatuses: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop -- 需按顺序触发有状态限流计数器
      const res = await handleFetch(
        new Request(`${ORIGIN}/api/shares`, {
          headers: { Authorization: "Bearer bad", "CF-Connecting-IP": attackerIp },
        }),
        env,
        NOW_MS,
        turnstile.fetchFn,
      );
      apiStatuses.push(res.status);
    }
    expect(apiStatuses).toEqual([401, 401, 429]);

    const validAdminRes = await handleFetch(
      new Request(`${ORIGIN}/api/shares`, {
        headers: { Authorization: `Bearer ${ADMIN_TOKEN}`, "CF-Connecting-IP": attackerIp },
      }),
      env,
      NOW_MS,
      turnstile.fetchFn,
    );
    expect(validAdminRes.status).toBe(200);

    // C. 同 IP 扫不存在的 slug：前 2 次 404，第 3 次 429
    const missStatuses: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop -- 需按顺序触发有状态限流计数器
      const res = await handleFetch(
        new Request(`${ORIGIN}/nonexistent-${i}/`, {
          headers: { "CF-Connecting-IP": attackerIp },
        }),
        env,
        NOW_MS,
        turnstile.fetchFn,
      );
      missStatuses.push(res.status);
    }
    expect(missStatuses).toEqual([404, 404, 429]);
  });
});
