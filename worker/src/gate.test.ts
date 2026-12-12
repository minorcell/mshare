import { describe, expect, it } from "vitest";
import { encryptToken } from "./crypto.ts";
import {
  applySecurityHeaders,
  buildAuthCookie,
  cookieNameFor,
  evaluateGate,
  parseCookie,
  renderPasswordPage,
} from "./gate.ts";
import type { ShareRecord } from "./share.ts";

const ADMIN_SECRET = "test-admin-secret";
const NOW_MS = Date.parse("2026-06-01T00:00:00.000Z");

async function createRecord(
  overrides: Partial<ShareRecord> = {},
  plainToken = "secret123",
): Promise<ShareRecord> {
  const mode = overrides.mode ?? "token";
  const encryptedToken =
    overrides.encryptedToken !== undefined
      ? overrides.encryptedToken
      : mode === "public"
        ? ""
        : await encryptToken(plainToken, ADMIN_SECRET);
  return {
    slug: "my-demo",
    activeRev: "r_1",
    mode,
    encryptedToken,
    expiresAt: "2026-06-08T00:00:00.000Z",
    enabled: true,
    spa: false,
    visits: 0,
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("gate", () => {
  describe("cookie helpers", () => {
    it("cookieNameFor 将短横线替换为下划线", () => {
      expect(cookieNameFor("my-demo-1")).toBe("mshare_t_my_demo_1");
    });

    it("parseCookie 正确解析编码值并跳过空头与非法片段", () => {
      expect(parseCookie(null, "a")).toBe("");
      expect(parseCookie("malformed; foo=bar%20baz; other=1", "foo")).toBe("bar baz");
      expect(parseCookie("foo=1; bar=2", "missing")).toBe("");
    });

    it("buildAuthCookie 生成带作用域与安全属性的 Set-Cookie 字符串", () => {
      const cookie = buildAuthCookie("my-demo", "a+b=c");
      expect(cookie).toBe(
        "mshare_t_my_demo=a%2Bb%3Dc; Path=/my-demo/; HttpOnly; Secure; SameSite=Lax; Max-Age=604800",
      );
    });
  });

  describe("applySecurityHeaders", () => {
    it("非公开资源设置防缓存头，公开资源不设置 Cache-Control", () => {
      const privateHeaders = new Headers();
      applySecurityHeaders(privateHeaders, false);
      expect(privateHeaders.get("X-Robots-Tag")).toBe("noindex, nofollow");
      expect(privateHeaders.get("Referrer-Policy")).toBe("no-referrer");
      expect(privateHeaders.get("Cache-Control")).toBe("private, no-store");

      const publicHeaders = new Headers();
      applySecurityHeaders(publicHeaders, true);
      expect(publicHeaders.get("X-Robots-Tag")).toBe("noindex, nofollow");
      expect(publicHeaders.get("Referrer-Policy")).toBe("no-referrer");
      expect(publicHeaders.get("Cache-Control")).toBeNull();
    });
  });

  describe("renderPasswordPage", () => {
    it("根据 invalid 标志渲染是否包含错误提示的 401 页面", async () => {
      const first = renderPasswordPage("my-demo", false);
      expect(first.status).toBe(401);
      expect(first.headers.get("Content-Type")).toContain("text/html");
      expect(first.headers.get("Cache-Control")).toBe("private, no-store");
      const firstHtml = await first.text();
      expect(firstHtml).toContain('action="/my-demo/_unlock"');
      expect(firstHtml).not.toContain("口令不正确");

      const retry = renderPasswordPage("my-demo", true);
      expect(retry.status).toBe(401);
      expect(await retry.text()).toContain("口令不正确，请重试。");

      const captcha = renderPasswordPage("my-demo", "captcha", 'site"&<key>');
      expect(captcha.status).toBe(403);
      const captchaHtml = await captcha.text();
      expect(captchaHtml).toContain("人机验证未通过，请重试。");
      expect(captchaHtml).toContain("https://challenges.cloudflare.com/turnstile/v0/api.js");
      expect(captchaHtml).toContain('data-sitekey="site&quot;&amp;&lt;key&gt;"');
      expect(captchaHtml).toContain('data-action="unlock"');

      const limited = renderPasswordPage("my-demo", "ratelimit");
      expect(limited.status).toBe(429);
      expect(limited.headers.get("Retry-After")).toBe("60");
      expect(await limited.text()).toContain("请求过于频繁，请稍后再试。");
    });
  });

  describe("evaluateGate", () => {
    it("下线或已过期的分享返回 410", async () => {
      const disabled = await createRecord({ enabled: false });
      const res1 = await evaluateGate(
        new Request("https://share.example.com/my-demo/"),
        disabled,
        "",
        ADMIN_SECRET,
        NOW_MS,
      );
      expect(res1.allowed).toBe(false);
      if (!res1.allowed) {
        expect(res1.response.status).toBe(410);
        expect(await res1.response.text()).toBe("该分享已下线");
      }

      const expired = await createRecord({ expiresAt: "2026-05-01T00:00:00.000Z" });
      const res2 = await evaluateGate(
        new Request("https://share.example.com/my-demo/"),
        expired,
        "",
        ADMIN_SECRET,
      );
      expect(res2.allowed).toBe(false);
      if (!res2.allowed) {
        expect(res2.response.status).toBe(410);
        expect(await res2.response.text()).toBe("该分享已过期");
      }
    });

    it("public 模式直接放行", async () => {
      const record = await createRecord({ mode: "public" });
      const res = await evaluateGate(
        new Request("https://share.example.com/my-demo/"),
        record,
        "",
        ADMIN_SECRET,
        NOW_MS,
      );
      expect(res).toEqual({ allowed: true });
    });

    it("POST /<slug>/_unlock 校验表单口令，成功 302 写 Cookie，失败或空值返回 401 页面", async () => {
      const record = await createRecord({ mode: "password" }, "pass-ok");

      const okForm = new FormData();
      okForm.set("token", "pass-ok");
      const okRes = await evaluateGate(
        new Request("https://share.example.com/my-demo/_unlock", {
          method: "POST",
          body: okForm,
        }),
        record,
        "_unlock",
        ADMIN_SECRET,
        NOW_MS,
      );
      expect(okRes.allowed).toBe(false);
      if (!okRes.allowed) {
        expect(okRes.response.status).toBe(302);
        expect(okRes.response.headers.get("Location")).toBe("/my-demo/");
        expect(okRes.response.headers.get("Set-Cookie")).toContain("mshare_t_my_demo=pass-ok");
      }

      const badForm = new FormData();
      badForm.set("token", "wrong");
      const badRes = await evaluateGate(
        new Request("https://share.example.com/my-demo/_unlock", {
          method: "POST",
          body: badForm,
        }),
        record,
        "_unlock",
        ADMIN_SECRET,
        NOW_MS,
      );
      expect(badRes.allowed).toBe(false);
      if (!badRes.allowed) {
        expect(badRes.response.status).toBe(401);
        expect(await badRes.response.text()).toContain("口令不正确");
      }

      const emptyForm = new FormData();
      const emptyRes = await evaluateGate(
        new Request("https://share.example.com/my-demo/_unlock", {
          method: "POST",
          body: emptyForm,
        }),
        record,
        "_unlock",
        ADMIN_SECRET,
        NOW_MS,
      );
      expect(emptyRes.allowed).toBe(false);
      if (!emptyRes.allowed) {
        expect(emptyRes.response.status).toBe(401);
      }
    });

    it("token 模式支持 ?token= 直达并剔除 token 参数后 302 重定向，错误 token 返回 401 页", async () => {
      const record = await createRecord({ mode: "token" }, "tok-123");

      const okRes = await evaluateGate(
        new Request("https://share.example.com/my-demo/?token=tok-123&tab=2"),
        record,
        "",
        ADMIN_SECRET,
        NOW_MS,
      );
      expect(okRes.allowed).toBe(false);
      if (!okRes.allowed) {
        expect(okRes.response.status).toBe(302);
        expect(okRes.response.headers.get("Location")).toBe("/my-demo/?tab=2");
        expect(okRes.response.headers.get("Set-Cookie")).toContain("mshare_t_my_demo=tok-123");
      }

      const badRes = await evaluateGate(
        new Request("https://share.example.com/my-demo/?token=wrong"),
        record,
        "",
        ADMIN_SECRET,
        NOW_MS,
      );
      expect(badRes.allowed).toBe(false);
      if (!badRes.allowed) {
        expect(badRes.response.status).toBe(401);
        expect(await badRes.response.text()).toContain("口令不正确");
      }
    });

    it("已携带合法 Cookie 放行，未认证时根入口返回口令页、子资源返回 401 纯文本", async () => {
      const record = await createRecord({ mode: "token" }, "tok-123");

      const authed = await evaluateGate(
        new Request("https://share.example.com/my-demo/app.js", {
          headers: { Cookie: `${cookieNameFor("my-demo")}=tok-123` },
        }),
        record,
        "app.js",
        ADMIN_SECRET,
        NOW_MS,
      );
      expect(authed).toEqual({ allowed: true });

      const rootUnauthed = await evaluateGate(
        new Request("https://share.example.com/my-demo/"),
        record,
        "",
        ADMIN_SECRET,
        NOW_MS,
      );
      expect(rootUnauthed.allowed).toBe(false);
      if (!rootUnauthed.allowed) {
        expect(rootUnauthed.response.status).toBe(401);
        expect(rootUnauthed.response.headers.get("Content-Type")).toContain("text/html");
      }

      const indexUnauthed = await evaluateGate(
        new Request("https://share.example.com/my-demo/index.html"),
        record,
        "index.html",
        ADMIN_SECRET,
        NOW_MS,
      );
      expect(indexUnauthed.allowed).toBe(false);
      if (!indexUnauthed.allowed) {
        expect(indexUnauthed.response.status).toBe(401);
        expect(indexUnauthed.response.headers.get("Content-Type")).toContain("text/html");
      }

      const assetUnauthed = await evaluateGate(
        new Request("https://share.example.com/my-demo/app.js"),
        record,
        "app.js",
        ADMIN_SECRET,
        NOW_MS,
      );
      expect(assetUnauthed.allowed).toBe(false);
      if (!assetUnauthed.allowed) {
        expect(assetUnauthed.response.status).toBe(401);
        expect(await assetUnauthed.response.text()).toBe("Unauthorized");
      }
    });

    it("支持 UNLOCK_RATE_LIMITER 拦截高频解锁与错误 ?token= 探测", async () => {
      const record = await createRecord({ mode: "token" }, "tok-123");
      let count = 0;
      const unlockRateLimiter = {
        async limit() {
          count += 1;
          return { success: count <= 1 };
        },
      };

      const form = new FormData();
      form.set("token", "wrong");
      const first = await evaluateGate(
        new Request("https://share.example.com/my-demo/_unlock", {
          method: "POST",
          body: form,
          headers: { "CF-Connecting-IP": "203.0.113.1" },
        }),
        record,
        "_unlock",
        ADMIN_SECRET,
        NOW_MS,
        { unlockRateLimiter },
      );
      expect(first.allowed).toBe(false);
      if (!first.allowed) expect(first.response.status).toBe(401);

      const form2 = new FormData();
      form2.set("token", "tok-123");
      const blocked = await evaluateGate(
        new Request("https://share.example.com/my-demo/_unlock", {
          method: "POST",
          body: form2,
          headers: { "CF-Connecting-IP": "203.0.113.1" },
        }),
        record,
        "_unlock",
        ADMIN_SECRET,
        NOW_MS,
        { unlockRateLimiter },
      );
      expect(blocked.allowed).toBe(false);
      if (!blocked.allowed) {
        expect(blocked.response.status).toBe(429);
        expect(blocked.response.headers.get("Retry-After")).toBe("60");
      }

      const badQueryBlocked = await evaluateGate(
        new Request("https://share.example.com/my-demo/?token=wrong", {
          headers: { "CF-Connecting-IP": "203.0.113.1" },
        }),
        record,
        "",
        ADMIN_SECRET,
        NOW_MS,
        { unlockRateLimiter },
      );
      expect(badQueryBlocked.allowed).toBe(false);
      if (!badQueryBlocked.allowed) {
        expect(badQueryBlocked.response.status).toBe(429);
      }
    });

    it("启用 Turnstile 时先验人机再验口令，半配置按 Fail-Closed 返回 503", async () => {
      const record = await createRecord({ mode: "token" }, "pass-ok");

      // 半配置：根入口、错误 ?token= 与 POST _unlock 均返回 503
      const misconfigured = { state: "misconfigured" as const };
      const m1 = await evaluateGate(
        new Request("https://share.example.com/my-demo/"),
        record,
        "",
        ADMIN_SECRET,
        NOW_MS,
        { turnstile: misconfigured },
      );
      expect(m1.allowed).toBe(false);
      if (!m1.allowed) expect(m1.response.status).toBe(503);

      const m2 = await evaluateGate(
        new Request("https://share.example.com/my-demo/?token=wrong"),
        record,
        "",
        ADMIN_SECRET,
        NOW_MS,
        { turnstile: misconfigured },
      );
      expect(m2.allowed).toBe(false);
      if (!m2.allowed) expect(m2.response.status).toBe(503);

      const mForm = new FormData();
      mForm.set("token", "pass-ok");
      const m3 = await evaluateGate(
        new Request("https://share.example.com/my-demo/_unlock", { method: "POST", body: mForm }),
        record,
        "_unlock",
        ADMIN_SECRET,
        NOW_MS,
        { turnstile: misconfigured },
      );
      expect(m3.allowed).toBe(false);
      if (!m3.allowed) expect(m3.response.status).toBe(503);

      // 完整配置：缺失 cf-turnstile-response 直接 403
      const enabled = { state: "enabled" as const, siteKey: "site-key", secretKey: "sec-key" };
      const failForm = new FormData();
      failForm.set("token", "pass-ok");
      const noCaptcha = await evaluateGate(
        new Request("https://share.example.com/my-demo/_unlock", {
          method: "POST",
          body: failForm,
        }),
        record,
        "_unlock",
        ADMIN_SECRET,
        NOW_MS,
        { turnstile: enabled },
      );
      expect(noCaptcha.allowed).toBe(false);
      if (!noCaptcha.allowed) {
        expect(noCaptcha.response.status).toBe(403);
        expect(await noCaptcha.response.text()).toContain("人机验证未通过");
      }

      // 完整配置：人机通过 + 口令正确返回 302
      const okForm = new FormData();
      okForm.set("token", "pass-ok");
      okForm.set("cf-turnstile-response", "valid-cf-token");
      const passed = await evaluateGate(
        new Request("https://share.example.com/my-demo/_unlock", {
          method: "POST",
          body: okForm,
        }),
        record,
        "_unlock",
        ADMIN_SECRET,
        NOW_MS,
        {
          turnstile: enabled,
          fetchFn: () =>
            Promise.resolve(
              new Response(
                JSON.stringify({
                  success: true,
                  action: "unlock",
                  hostname: "share.example.com",
                }),
                { status: 200 },
              ),
            ),
        },
      );
      expect(passed.allowed).toBe(false);
      if (!passed.allowed) {
        expect(passed.response.status).toBe(302);
        expect(passed.response.headers.get("Set-Cookie")).toContain("mshare_t_my_demo=pass-ok");
      }
    });
  });
});
