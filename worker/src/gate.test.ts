import { describe, expect, it } from "vitest";
import { encryptToken, signShareSession, verifyShareSession } from "./crypto.ts";
import {
  applySecurityHeaders,
  buildAuthCookie,
  cookieNameFor,
  evaluateGate,
  parseCookie,
  renderPasswordPage,
  renderTurnstileMisconfiguredResponse,
  type PasswordPageReason,
} from "./gate.ts";
import type { ShareRecord } from "./share.ts";

const ADMIN_SECRET = "test-admin-secret";
const NOW_MS = Date.parse("2026-06-01T00:00:00.000Z");
const CJK_REGEX = /[\u4e00-\u9fff]/;
const PLACEHOLDER_REGEX = /\{\{[^}]+\}\}/;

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

function assertGateHtmlSecurityHeaders(res: Response): void {
  expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
  expect(res.headers.get("X-Frame-Options")).toBe("DENY");
  expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
  expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(res.headers.get("Strict-Transport-Security")).toBe("max-age=31536000; includeSubDomains");
  expect(res.headers.get("Cache-Control")).toBe("private, no-store");
}

function assertPlainTextSecurityHeaders(res: Response): void {
  expect(res.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");
  expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
  expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(res.headers.get("Strict-Transport-Security")).toBe("max-age=31536000; includeSubDomains");
  expect(res.headers.get("Cache-Control")).toBe("private, no-store");
}

describe("gate", () => {
  describe("cookie helpers", () => {
    it("cookieNameFor replaces hyphens with underscores", () => {
      expect(cookieNameFor("my-demo-1")).toBe("mshare_t_my_demo_1");
    });

    it("parseCookie decodes URI-encoded values and skips empty or malformed segments", () => {
      expect(parseCookie(null, "a")).toBe("");
      expect(parseCookie("malformed; foo=bar%20baz; other=1", "foo")).toBe("bar baz");
      expect(parseCookie("foo=1; bar=2", "missing")).toBe("");
      expect(parseCookie("foo=%E0%A4%A; other=1", "foo")).toBe("");
      expect(parseCookie("foo=%ZZ", "foo")).toBe("");
    });

    it("buildAuthCookie produces a path-scoped HttpOnly Secure SameSite=Lax cookie header", () => {
      const cookie = buildAuthCookie("my-demo", "a+b=c");
      expect(cookie).toBe(
        "mshare_t_my_demo=a%2Bb%3Dc; Path=/my-demo/; HttpOnly; Secure; SameSite=Lax; Max-Age=604800",
      );
    });
  });

  describe("applySecurityHeaders", () => {
    it("sets Cache-Control private, no-store for non-public responses and omits it for public responses", () => {
      const privateHeaders = new Headers();
      applySecurityHeaders(privateHeaders, false);
      expect(privateHeaders.get("X-Robots-Tag")).toBe("noindex, nofollow");
      expect(privateHeaders.get("Referrer-Policy")).toBe("no-referrer");
      expect(privateHeaders.get("X-Content-Type-Options")).toBe("nosniff");
      expect(privateHeaders.get("Strict-Transport-Security")).toBe(
        "max-age=31536000; includeSubDomains",
      );
      expect(privateHeaders.get("Cache-Control")).toBe("private, no-store");

      const publicHeaders = new Headers();
      applySecurityHeaders(publicHeaders, true);
      expect(publicHeaders.get("X-Robots-Tag")).toBe("noindex, nofollow");
      expect(publicHeaders.get("Referrer-Policy")).toBe("no-referrer");
      expect(publicHeaders.get("Cache-Control")).toBeNull();
    });

    it("omits X-Robots-Tag and sets strict-origin-when-cross-origin only when isIndexable is true", () => {
      const indexablePublic = new Headers();
      applySecurityHeaders(indexablePublic, true, true);
      expect(indexablePublic.get("X-Robots-Tag")).toBeNull();
      expect(indexablePublic.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
      expect(indexablePublic.get("X-Content-Type-Options")).toBe("nosniff");
      expect(indexablePublic.get("Strict-Transport-Security")).toBe(
        "max-age=31536000; includeSubDomains",
      );
      expect(indexablePublic.get("Cache-Control")).toBeNull();

      const nonIndexablePublic = new Headers();
      applySecurityHeaders(nonIndexablePublic, true, false);
      expect(nonIndexablePublic.get("X-Robots-Tag")).toBe("noindex, nofollow");
      expect(nonIndexablePublic.get("Referrer-Policy")).toBe("no-referrer");
      expect(nonIndexablePublic.get("Cache-Control")).toBeNull();

      const nonIndexablePrivate = new Headers();
      applySecurityHeaders(nonIndexablePrivate, false, false);
      expect(nonIndexablePrivate.get("X-Robots-Tag")).toBe("noindex, nofollow");
      expect(nonIndexablePrivate.get("Referrer-Policy")).toBe("no-referrer");
      expect(nonIndexablePrivate.get("Cache-Control")).toBe("private, no-store");
    });
  });

  describe("renderPasswordPage", () => {
    it("renders English unlock gate for all 4 reasons with expected status codes, headers, and zero CJK/placeholders", async () => {
      const cases: Array<{
        reason: PasswordPageReason;
        status: number;
        expectedMessage: string | null;
        retryAfter: string | null;
      }> = [
        { reason: "none", status: 401, expectedMessage: null, retryAfter: null },
        {
          reason: "invalid",
          status: 401,
          expectedMessage: "Invalid access token. Please try again.",
          retryAfter: null,
        },
        {
          reason: "captcha",
          status: 403,
          expectedMessage: "Verification failed. Please try again.",
          retryAfter: null,
        },
        {
          reason: "ratelimit",
          status: 429,
          expectedMessage: "Too many attempts. Please try again later.",
          retryAfter: "60",
        },
      ];

      await Promise.all(
        cases.map(async (tc) => {
          const res = renderPasswordPage("my-demo", tc.reason);
          expect(res.status).toBe(tc.status);
          expect(res.headers.get("Retry-After")).toBe(tc.retryAfter);
          assertGateHtmlSecurityHeaders(res);

          const html = await res.text();
          expect(html).toContain('<html lang="en">');
          expect(html).toContain('action="/my-demo/_unlock"');
          expect(html).toContain("<title>Unlock Share — my-demo</title>");
          expect(html).toContain(
            "https://raw.githubusercontent.com/minorcell/mshare/main/assets/logo.png",
          );
          expect(html).toContain('class="brand-logo"');
          expect(html).toContain("https://share.minorcell.dev/mshare/");
          expect(html).toContain("Shared with");
          expect(html).toContain("Host your own");
          expect(html).not.toContain("Path-scoped HttpOnly session");
          expect(html).not.toContain("noindex · no-store");
          expect(html).not.toContain('<div class="brand-mark">m</div>');
          expect(html).not.toContain("brand-mark");
          expect(CJK_REGEX.test(html)).toBe(false);
          expect(PLACEHOLDER_REGEX.test(html)).toBe(false);
          expect(html).not.toContain("challenges.cloudflare.com/turnstile");

          if (tc.expectedMessage) {
            expect(html).toContain(`<div class="err">${tc.expectedMessage}</div>`);
          } else {
            expect(html).not.toContain('<div class="err">');
          }
        }),
      );

      // Boolean shorthands (default false -> none, true -> invalid)
      const defaultRes = renderPasswordPage("my-demo");
      expect(defaultRes.status).toBe(401);
      expect(await defaultRes.text()).not.toContain('<div class="err">');

      const trueRes = renderPasswordPage("my-demo", true);
      expect(trueRes.status).toBe(401);
      expect(await trueRes.text()).toContain("Invalid access token. Please try again.");
    });

    it("escapes HTML special characters in slug and turnstileSiteKey to prevent XSS", async () => {
      const xssSlug = 'demo"><script>alert(1)</script>&x';
      const xssSiteKey = 'site"&<key>';

      const res = renderPasswordPage(xssSlug, "captcha", xssSiteKey);
      expect(res.status).toBe(403);
      assertGateHtmlSecurityHeaders(res);

      const html = await res.text();
      expect(CJK_REGEX.test(html)).toBe(false);
      expect(PLACEHOLDER_REGEX.test(html)).toBe(false);

      // Raw HTML tags must never appear unescaped
      expect(html).not.toContain("<script>alert(1)</script>");
      expect(html).not.toContain("<key>");

      const escapedSlug = "demo&quot;&gt;&lt;script&gt;alert(1)&lt;/script&gt;&amp;x";
      expect(html).toContain(`<title>Unlock Share — ${escapedSlug}</title>`);
      expect(html).toContain(`action="/${escapedSlug}/_unlock"`);
      expect(html).toContain(`/${escapedSlug}/`);

      expect(html).toContain("https://challenges.cloudflare.com/turnstile/v0/api.js");
      expect(html).toContain('data-sitekey="site&quot;&amp;&lt;key&gt;"');
      expect(html).toContain('data-action="unlock"');
      expect(html).toContain('data-theme="auto"');
    });

    it("removes mshare branding, logo, and outbound attribution when hideBranding is true", async () => {
      const res = renderPasswordPage("client-demo", "none", undefined, true);
      expect(res.status).toBe(401);
      assertGateHtmlSecurityHeaders(res);

      const html = await res.text();
      expect(html).toContain("<title>Unlock Share — client-demo</title>");
      expect(html).toContain("Private Preview");
      expect(html).toContain("/client-demo/");
      expect(html).not.toContain("mshare");
      expect(html).not.toContain("https://share.minorcell.dev/mshare/");
      expect(html).not.toContain('rel="icon"');
      expect(html).not.toContain("<footer");
      expect(PLACEHOLDER_REGEX.test(html)).toBe(false);
    });
  });

  describe("renderTurnstileMisconfiguredResponse", () => {
    it("returns fail-closed 503 plain English response with security headers", async () => {
      const res = renderTurnstileMisconfiguredResponse();
      expect(res.status).toBe(503);
      assertPlainTextSecurityHeaders(res);
      const body = await res.text();
      expect(body).toBe(
        "Turnstile is misconfigured: both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY must be set.",
      );
      expect(CJK_REGEX.test(body)).toBe(false);
    });
  });

  describe("evaluateGate", () => {
    it("returns 410 with clean English text and security headers for revoked or expired shares", async () => {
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
        expect(res1.response.headers.get("Clear-Site-Data")).toBe('"cache", "storage"');
        assertPlainTextSecurityHeaders(res1.response);
        const body = await res1.response.text();
        expect(body).toBe("This share has been revoked.");
        expect(CJK_REGEX.test(body)).toBe(false);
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
        expect(res2.response.headers.get("Clear-Site-Data")).toBe('"cache", "storage"');
        assertPlainTextSecurityHeaders(res2.response);
        const body = await res2.response.text();
        expect(body).toBe("This share has expired.");
        expect(CJK_REGEX.test(body)).toBe(false);
      }
    });

    it("returns branded HTML 410 status pages for browser document requests and respects hideBranding", async () => {
      const disabled = await createRecord({ enabled: false });
      const browserHeaders = {
        Accept: "text/html,application/xhtml+xml",
        "Sec-Fetch-Dest": "document",
      };

      const revokedRes = await evaluateGate(
        new Request("https://share.example.com/my-demo/", { headers: browserHeaders }),
        disabled,
        "",
        ADMIN_SECRET,
        NOW_MS,
      );
      expect(revokedRes.allowed).toBe(false);
      if (!revokedRes.allowed) {
        expect(revokedRes.response.status).toBe(410);
        expect(revokedRes.response.headers.get("Clear-Site-Data")).toBe('"cache", "storage"');
        assertGateHtmlSecurityHeaders(revokedRes.response);
        const html = await revokedRes.response.text();
        expect(html).toContain("Share unavailable");
        expect(html).toContain("410 · REVOKED");
        expect(html).toContain("https://share.minorcell.dev/mshare/");
      }

      const expired = await createRecord({ expiresAt: "2026-05-01T00:00:00.000Z" });
      const expiredRes = await evaluateGate(
        new Request("https://share.example.com/my-demo/", { headers: browserHeaders }),
        expired,
        "",
        ADMIN_SECRET,
        NOW_MS,
        {
          hideBranding: true,
        },
      );
      expect(expiredRes.allowed).toBe(false);
      if (!expiredRes.allowed) {
        expect(expiredRes.response.status).toBe(410);
        expect(expiredRes.response.headers.get("Clear-Site-Data")).toBe('"cache", "storage"');
        assertGateHtmlSecurityHeaders(expiredRes.response);
        const html = await expiredRes.response.text();
        expect(html).toContain("Share expired");
        expect(html).toContain("410 · EXPIRED");
        expect(html).not.toContain("mshare");
      }

      // Subresource requests on an expired share stay lightweight text/plain
      const scriptRes = await evaluateGate(
        new Request("https://share.example.com/my-demo/app.js", {
          headers: { Accept: "text/html,*/*", "Sec-Fetch-Dest": "script" },
        }),
        expired,
        "app.js",
        ADMIN_SECRET,
        NOW_MS,
      );
      expect(scriptRes.allowed).toBe(false);
      if (!scriptRes.allowed) {
        expect(scriptRes.response.status).toBe(410);
        assertPlainTextSecurityHeaders(scriptRes.response);
        expect(await scriptRes.response.text()).toBe("This share has expired.");
      }
    });

    it("allows public shares directly without authentication", async () => {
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

    it("validates POST /<slug>/_unlock form token: 302 + Set-Cookie on match, 401 gate on invalid/empty", async () => {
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
        const setCookie = okRes.response.headers.get("Set-Cookie") ?? "";
        expect(setCookie).toMatch(/^mshare_t_my_demo=\d+\.[0-9a-f]{64};/);
        expect(setCookie).not.toContain("pass-ok");
        const cookieVal = parseCookie(setCookie.split(";")[0], cookieNameFor("my-demo"));
        expect(
          await verifyShareSession(cookieVal, "my-demo", "pass-ok", ADMIN_SECRET, NOW_MS),
        ).toBe(true);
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
        const html = await badRes.response.text();
        expect(html).toContain("Invalid access token. Please try again.");
        expect(CJK_REGEX.test(html)).toBe(false);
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
        expect(await emptyRes.response.text()).toContain("Invalid access token. Please try again.");
      }
    });

    it("supports ?token= direct unlock in token mode with clean redirect, and 401 gate on wrong token", async () => {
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
        const setCookie = okRes.response.headers.get("Set-Cookie") ?? "";
        expect(setCookie).toMatch(/^mshare_t_my_demo=\d+\.[0-9a-f]{64};/);
        expect(setCookie).not.toContain("tok-123");
        const cookieVal = parseCookie(setCookie.split(";")[0], cookieNameFor("my-demo"));
        expect(
          await verifyShareSession(cookieVal, "my-demo", "tok-123", ADMIN_SECRET, NOW_MS),
        ).toBe(true);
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
        const html = await badRes.response.text();
        expect(html).toContain("Invalid access token. Please try again.");
        expect(CJK_REGEX.test(html)).toBe(false);
      }
    });

    it("allows requests with valid signed cookie, serves 401 HTML gate on root/index.html, and 401 plain text on sub-assets", async () => {
      const record = await createRecord({ mode: "token" }, "tok-123");
      const signedSession = await signShareSession(
        "my-demo",
        "tok-123",
        ADMIN_SECRET,
        NOW_MS + 60_000,
      );

      const authed = await evaluateGate(
        new Request("https://share.example.com/my-demo/app.js", {
          headers: { Cookie: `${cookieNameFor("my-demo")}=${signedSession}` },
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
        assertGateHtmlSecurityHeaders(rootUnauthed.response);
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
        assertGateHtmlSecurityHeaders(indexUnauthed.response);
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
        assertPlainTextSecurityHeaders(assetUnauthed.response);
        expect(await assetUnauthed.response.text()).toBe("Unauthorized");
      }
    });

    it("enforces UNLOCK_RATE_LIMITER on high-frequency POST unlocks and wrong ?token= probes", async () => {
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
        expect(await blocked.response.text()).toContain(
          "Too many attempts. Please try again later.",
        );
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
        expect(badQueryBlocked.response.headers.get("Retry-After")).toBe("60");
      }
    });

    it("verifies Turnstile before token when enabled, and fails closed with 503 when misconfigured", async () => {
      const record = await createRecord({ mode: "token" }, "pass-ok");
      const expectedMisconfiguredBody =
        "Turnstile is misconfigured: both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY must be set.";

      // Partially configured Turnstile: root entry, invalid ?token=, and POST _unlock all fail closed with 503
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
      if (!m1.allowed) {
        expect(m1.response.status).toBe(503);
        expect(await m1.response.text()).toBe(expectedMisconfiguredBody);
      }

      const m2 = await evaluateGate(
        new Request("https://share.example.com/my-demo/?token=wrong"),
        record,
        "",
        ADMIN_SECRET,
        NOW_MS,
        { turnstile: misconfigured },
      );
      expect(m2.allowed).toBe(false);
      if (!m2.allowed) {
        expect(m2.response.status).toBe(503);
        expect(await m2.response.text()).toBe(expectedMisconfiguredBody);
      }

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
      if (!m3.allowed) {
        expect(m3.response.status).toBe(503);
        expect(await m3.response.text()).toBe(expectedMisconfiguredBody);
      }

      // Fully configured Turnstile: missing cf-turnstile-response returns 403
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
        const html = await noCaptcha.response.text();
        expect(html).toContain("Verification failed. Please try again.");
        expect(CJK_REGEX.test(html)).toBe(false);
      }

      // Fully configured Turnstile: valid Turnstile + valid token returns 302 with auth cookie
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
        const setCookie = passed.response.headers.get("Set-Cookie") ?? "";
        expect(setCookie).toMatch(/^mshare_t_my_demo=\d+\.[0-9a-f]{64};/);
        expect(setCookie).not.toContain("pass-ok");
      }
    });

    it("rejects raw plaintext share token in Cookie so attackers cannot bypass Turnstile or rate limits", async () => {
      const record = await createRecord({ mode: "password" }, "pass-ok");
      const rawCookie = `${cookieNameFor("my-demo")}=pass-ok`;

      const rootAttempt = await evaluateGate(
        new Request("https://share.example.com/my-demo/", {
          headers: { Cookie: rawCookie },
        }),
        record,
        "",
        ADMIN_SECRET,
        NOW_MS,
      );
      expect(rootAttempt.allowed).toBe(false);
      if (!rootAttempt.allowed) {
        expect(rootAttempt.response.status).toBe(401);
        assertGateHtmlSecurityHeaders(rootAttempt.response);
      }

      const assetAttempt = await evaluateGate(
        new Request("https://share.example.com/my-demo/app.js", {
          headers: { Cookie: rawCookie },
        }),
        record,
        "app.js",
        ADMIN_SECRET,
        NOW_MS,
      );
      expect(assetAttempt.allowed).toBe(false);
      if (!assetAttempt.allowed) {
        expect(assetAttempt.response.status).toBe(401);
        assertPlainTextSecurityHeaders(assetAttempt.response);
      }
    });

    it("accepts signed cookies from /_unlock and ?token= and immediately rejects them after token rotation", async () => {
      const recordV1 = await createRecord({ mode: "token" }, "tok-v1");

      // Issue cookie via POST /_unlock
      const form = new FormData();
      form.set("token", "tok-v1");
      const unlockRes = await evaluateGate(
        new Request("https://share.example.com/my-demo/_unlock", { method: "POST", body: form }),
        recordV1,
        "_unlock",
        ADMIN_SECRET,
        NOW_MS,
      );
      expect(unlockRes.allowed).toBe(false);
      const unlockCookie = !unlockRes.allowed
        ? (unlockRes.response.headers.get("Set-Cookie") ?? "").split(";")[0]
        : "";

      // Issue cookie via ?token=
      const queryRes = await evaluateGate(
        new Request("https://share.example.com/my-demo/?token=tok-v1"),
        recordV1,
        "",
        ADMIN_SECRET,
        NOW_MS,
      );
      expect(queryRes.allowed).toBe(false);
      const queryCookie = !queryRes.allowed
        ? (queryRes.response.headers.get("Set-Cookie") ?? "").split(";")[0]
        : "";

      // Both cookies are accepted before rotation
      for (const cookie of [unlockCookie, queryCookie]) {
        // eslint-disable-next-line no-await-in-loop
        const ok = await evaluateGate(
          new Request("https://share.example.com/my-demo/", { headers: { Cookie: cookie } }),
          recordV1,
          "",
          ADMIN_SECRET,
          NOW_MS,
        );
        expect(ok).toEqual({ allowed: true });
      }

      // Rotate share token -> both previously issued signed cookies are immediately rejected
      const recordV2 = await createRecord({ mode: "token" }, "tok-v2");
      for (const cookie of [unlockCookie, queryCookie]) {
        // eslint-disable-next-line no-await-in-loop
        const rejected = await evaluateGate(
          new Request("https://share.example.com/my-demo/", { headers: { Cookie: cookie } }),
          recordV2,
          "",
          ADMIN_SECRET,
          NOW_MS,
        );
        expect(rejected.allowed).toBe(false);
        if (!rejected.allowed) {
          expect(rejected.response.status).toBe(401);
        }
      }
    });

    it("rate-limits invalid Cookie attempts (429 HTML gate on root/index.html, 429 plain text on subpath)", async () => {
      const record = await createRecord({ mode: "token" }, "tok-123");
      const throttledLimiter = {
        async limit() {
          return { success: false };
        },
      };
      const badCookieHeaders = {
        Cookie: `${cookieNameFor("my-demo")}=forged-cookie-value`,
        "CF-Connecting-IP": "203.0.113.77",
      };

      const rootBlocked = await evaluateGate(
        new Request("https://share.example.com/my-demo/", { headers: badCookieHeaders }),
        record,
        "",
        ADMIN_SECRET,
        NOW_MS,
        { unlockRateLimiter: throttledLimiter },
      );
      expect(rootBlocked.allowed).toBe(false);
      if (!rootBlocked.allowed) {
        expect(rootBlocked.response.status).toBe(429);
        expect(rootBlocked.response.headers.get("Retry-After")).toBe("60");
        assertGateHtmlSecurityHeaders(rootBlocked.response);
        expect(await rootBlocked.response.text()).toContain(
          "Too many attempts. Please try again later.",
        );
      }

      const indexBlocked = await evaluateGate(
        new Request("https://share.example.com/my-demo/index.html", { headers: badCookieHeaders }),
        record,
        "index.html",
        ADMIN_SECRET,
        NOW_MS,
        { unlockRateLimiter: throttledLimiter },
      );
      expect(indexBlocked.allowed).toBe(false);
      if (!indexBlocked.allowed) {
        expect(indexBlocked.response.status).toBe(429);
        expect(indexBlocked.response.headers.get("Retry-After")).toBe("60");
        assertGateHtmlSecurityHeaders(indexBlocked.response);
      }

      const subpathBlocked = await evaluateGate(
        new Request("https://share.example.com/my-demo/app.js", { headers: badCookieHeaders }),
        record,
        "app.js",
        ADMIN_SECRET,
        NOW_MS,
        { unlockRateLimiter: throttledLimiter },
      );
      expect(subpathBlocked.allowed).toBe(false);
      if (!subpathBlocked.allowed) {
        expect(subpathBlocked.response.status).toBe(429);
        expect(subpathBlocked.response.headers.get("Retry-After")).toBe("60");
        assertPlainTextSecurityHeaders(subpathBlocked.response);
        expect(await subpathBlocked.response.text()).toBe("Too Many Requests");
      }
    });

    it("blocks ?token= with 429 even when the correct token is supplied while throttled", async () => {
      const record = await createRecord({ mode: "token" }, "tok-123");
      const throttledLimiter = {
        async limit() {
          return { success: false };
        },
      };

      const res = await evaluateGate(
        new Request("https://share.example.com/my-demo/?token=tok-123", {
          headers: { "CF-Connecting-IP": "203.0.113.88" },
        }),
        record,
        "",
        ADMIN_SECRET,
        NOW_MS,
        { unlockRateLimiter: throttledLimiter },
      );
      expect(res.allowed).toBe(false);
      if (!res.allowed) {
        expect(res.response.status).toBe(429);
        expect(res.response.headers.get("Retry-After")).toBe("60");
        expect(res.response.headers.get("Set-Cookie")).toBeNull();
        assertGateHtmlSecurityHeaders(res.response);
      }
    });

    it("handles malformed percent-encoding in Cookie header cleanly without throwing 500", async () => {
      const record = await createRecord({ mode: "token" }, "tok-123");
      const res = await evaluateGate(
        new Request("https://share.example.com/my-demo/", {
          headers: { Cookie: `${cookieNameFor("my-demo")}=%E0%A4%A` },
        }),
        record,
        "",
        ADMIN_SECRET,
        NOW_MS,
      );
      expect(res.allowed).toBe(false);
      if (!res.allowed) {
        expect(res.response.status).toBe(401);
        assertGateHtmlSecurityHeaders(res.response);
      }
    });

    it("skips decryptToken for unauthenticated requests without cookie, ?token=, or POST _unlock", async () => {
      const brokenCipherRecord = await createRecord({
        mode: "token",
        encryptedToken: "not-valid-cipher",
      });

      const rootRes = await evaluateGate(
        new Request("https://share.example.com/my-demo/"),
        brokenCipherRecord,
        "",
        ADMIN_SECRET,
        NOW_MS,
      );
      expect(rootRes.allowed).toBe(false);
      if (!rootRes.allowed) {
        expect(rootRes.response.status).toBe(401);
        assertGateHtmlSecurityHeaders(rootRes.response);
      }

      const assetRes = await evaluateGate(
        new Request("https://share.example.com/my-demo/app.js"),
        brokenCipherRecord,
        "app.js",
        ADMIN_SECRET,
        NOW_MS,
      );
      expect(assetRes.allowed).toBe(false);
      if (!assetRes.allowed) {
        expect(assetRes.response.status).toBe(401);
        assertPlainTextSecurityHeaders(assetRes.response);
        expect(await assetRes.response.text()).toBe("Unauthorized");
      }
    });
  });
});
