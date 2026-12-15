import { decryptToken, signShareSession, timingSafeEqual, verifyShareSession } from "./crypto.ts";
import type { RateLimiter } from "./env.ts";
import { checkRateLimit, getClientIp } from "./ratelimit.ts";
import { isExpired, type ShareRecord } from "./share.ts";
import {
  TURNSTILE_UNLOCK_ACTION,
  verifyTurnstileToken,
  type TurnstileConfig,
} from "./turnstile.ts";
import gateHtmlTemplate from "./ui/gate.html";

/** 按 slug 隔离的 Cookie 名称 */
export function cookieNameFor(slug: string): string {
  return `mshare_t_${slug.replace(/-/g, "_")}`;
}

const SHARE_SESSION_TTL_SECONDS = 604_800;

/** Parse a named value from a Cookie header safely */
export function parseCookie(header: string | null, name: string): string {
  if (!header) return "";
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) {
      try {
        return decodeURIComponent(part.slice(idx + 1).trim());
      } catch {
        return "";
      }
    }
  }
  return "";
}

/** Build a slug-scoped HttpOnly secure auth cookie header */
export function buildAuthCookie(slug: string, sessionValue: string): string {
  return `${cookieNameFor(slug)}=${encodeURIComponent(sessionValue)}; Path=/${slug}/; HttpOnly; Secure; SameSite=Lax; Max-Age=${SHARE_SESSION_TTL_SECONDS}`;
}

/** Apply unified security, referrer, robots, and cache headers */
export function applySecurityHeaders(
  headers: Headers,
  isPublic: boolean,
  isIndexable = false,
): void {
  if (isIndexable) {
    headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  } else {
    headers.set("X-Robots-Tag", "noindex, nofollow");
    headers.set("Referrer-Policy", "no-referrer");
  }
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  if (!isPublic) {
    headers.set("Cache-Control", "private, no-store");
  }
}

export type PasswordPageReason = "none" | "invalid" | "captcha" | "ratelimit";

const PASSWORD_PAGE_ERRORS: Record<PasswordPageReason, { status: number; message: string }> = {
  none: { status: 401, message: "" },
  invalid: { status: 401, message: "Invalid access token. Please try again." },
  captcha: { status: 403, message: "Verification failed. Please try again." },
  ratelimit: { status: 429, message: "Too many attempts. Please try again later." },
};

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/"/g, "&quot;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** Fail-closed 503 response when Turnstile is only partially configured */
export function renderTurnstileMisconfiguredResponse(): Response {
  const headers = new Headers({ "Content-Type": "text/plain; charset=utf-8" });
  applySecurityHeaders(headers, false);
  return new Response(
    "Turnstile is misconfigured: both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY must be set.",
    { status: 503, headers },
  );
}

/** Render the standalone English password unlock page (with optional Cloudflare Turnstile) */
export function renderPasswordPage(
  slug: string,
  reason: boolean | PasswordPageReason = false,
  turnstileSiteKey?: string,
): Response {
  const normalized: PasswordPageReason =
    reason === true ? "invalid" : reason === false ? "none" : reason;
  const { status, message } = PASSWORD_PAGE_ERRORS[normalized];
  const safeSlug = escapeHtmlAttr(slug);
  const turnstileScript = turnstileSiteKey
    ? '\n  <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>'
    : "";
  const errorBlock = message ? `\n    <div class="err">${message}</div>` : "";
  const turnstileWidget = turnstileSiteKey
    ? `\n    <div class="cf-turnstile" data-sitekey="${escapeHtmlAttr(turnstileSiteKey)}" data-action="${TURNSTILE_UNLOCK_ACTION}" data-theme="auto"></div>`
    : "";

  const replacements: Record<string, string> = {
    SLUG: safeSlug,
    TURNSTILE_SCRIPT: turnstileScript,
    ERROR_BLOCK: errorBlock,
    TURNSTILE_WIDGET: turnstileWidget,
  };
  const html = gateHtmlTemplate.replace(
    /\{\{(SLUG|TURNSTILE_SCRIPT|ERROR_BLOCK|TURNSTILE_WIDGET)\}\}/g,
    (_, key: string) => replacements[key],
  );

  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "X-Frame-Options": "DENY",
  });
  if (normalized === "ratelimit") {
    headers.set("Retry-After", "60");
  }
  applySecurityHeaders(headers, false);
  return new Response(html, { status, headers });
}

export type GateResult = { allowed: true } | { allowed: false; response: Response };

export interface GateOptions {
  unlockRateLimiter?: RateLimiter;
  turnstile?: TurnstileConfig;
  fetchFn?: typeof fetch;
}

/**
 * 统一访问控制入口：检查启停、过期时间、POST /<slug>/_unlock（限流 + 可选 Turnstile）、?token= 与 Cookie。
 */
export async function evaluateGate(
  request: Request,
  record: ShareRecord,
  subPath: string,
  adminSecret: string,
  nowMs = Date.now(),
  options: GateOptions = {},
): Promise<GateResult> {
  if (!record.enabled) {
    const headers = new Headers({
      "Content-Type": "text/plain; charset=utf-8",
      "Clear-Site-Data": '"cache", "storage"',
    });
    applySecurityHeaders(headers, false);
    return {
      allowed: false,
      response: new Response("This share has been revoked.", { status: 410, headers }),
    };
  }

  if (isExpired(record, nowMs)) {
    const headers = new Headers({
      "Content-Type": "text/plain; charset=utf-8",
      "Clear-Site-Data": '"cache", "storage"',
    });
    applySecurityHeaders(headers, false);
    return {
      allowed: false,
      response: new Response("This share has expired.", { status: 410, headers }),
    };
  }

  if (record.mode === "public") {
    return { allowed: true };
  }

  const turnstile = options.turnstile ?? { state: "disabled" };
  const siteKey = turnstile.state === "enabled" ? turnstile.siteKey : undefined;
  const url = new URL(request.url);
  const clientIp = getClientIp(request);

  // 处理口令表单提交：POST /<slug>/_unlock（顺序：配置检查 -> 限流 -> Turnstile -> 口令比对）
  if (request.method === "POST" && subPath === "_unlock") {
    if (turnstile.state === "misconfigured") {
      return { allowed: false, response: renderTurnstileMisconfiguredResponse() };
    }

    const withinLimit = await checkRateLimit(
      options.unlockRateLimiter,
      `unlock:${clientIp}:${record.slug}`,
    );
    if (!withinLimit) {
      return { allowed: false, response: renderPasswordPage(record.slug, "ratelimit", siteKey) };
    }

    const form = await request.formData();

    if (turnstile.state === "enabled") {
      const cfToken = String(form.get("cf-turnstile-response") ?? "");
      const human = await verifyTurnstileToken({
        secretKey: turnstile.secretKey,
        token: cfToken,
        expectedHostname: url.hostname,
        expectedAction: TURNSTILE_UNLOCK_ACTION,
        remoteIp: clientIp,
        fetchFn: options.fetchFn,
      });
      if (!human) {
        return { allowed: false, response: renderPasswordPage(record.slug, "captcha", siteKey) };
      }
    }

    const expected = await decryptToken(record.encryptedToken, adminSecret);
    const submitted = String(form.get("token") ?? "");
    if (timingSafeEqual(submitted, expected)) {
      const session = await signShareSession(
        record.slug,
        expected,
        adminSecret,
        nowMs + SHARE_SESSION_TTL_SECONDS * 1000,
      );
      const headers = new Headers({
        Location: `/${record.slug}/`,
        "Set-Cookie": buildAuthCookie(record.slug, session),
      });
      applySecurityHeaders(headers, false);
      return { allowed: false, response: new Response(null, { status: 302, headers }) };
    }
    return { allowed: false, response: renderPasswordPage(record.slug, "invalid", siteKey) };
  }

  // In token mode, accept ?token=... once, issue a signed session cookie, and redirect cleanly
  if (record.mode === "token") {
    const queryToken = url.searchParams.get("token");
    if (queryToken !== null) {
      const withinLimit = await checkRateLimit(
        options.unlockRateLimiter,
        `unlock:${clientIp}:${record.slug}`,
      );
      if (!withinLimit) {
        return { allowed: false, response: renderPasswordPage(record.slug, "ratelimit", siteKey) };
      }

      const expected = await decryptToken(record.encryptedToken, adminSecret);
      if (timingSafeEqual(queryToken, expected)) {
        url.searchParams.delete("token");
        const session = await signShareSession(
          record.slug,
          expected,
          adminSecret,
          nowMs + SHARE_SESSION_TTL_SECONDS * 1000,
        );
        const headers = new Headers({
          Location: url.pathname + url.search,
          "Set-Cookie": buildAuthCookie(record.slug, session),
        });
        applySecurityHeaders(headers, false);
        return { allowed: false, response: new Response(null, { status: 302, headers }) };
      }

      if (turnstile.state === "misconfigured") {
        return { allowed: false, response: renderTurnstileMisconfiguredResponse() };
      }
      return { allowed: false, response: renderPasswordPage(record.slug, "invalid", siteKey) };
    }
  }

  // Verify signed slug-scoped session cookie; rate-limit invalid cookie attempts
  const cookieVal = parseCookie(request.headers.get("Cookie"), cookieNameFor(record.slug));
  if (cookieVal) {
    const expected = await decryptToken(record.encryptedToken, adminSecret);
    const validSession = await verifyShareSession(
      cookieVal,
      record.slug,
      expected,
      adminSecret,
      nowMs,
    );
    if (validSession) {
      return { allowed: true };
    }
    const withinLimit = await checkRateLimit(
      options.unlockRateLimiter,
      `unlock:${clientIp}:${record.slug}`,
    );
    if (!withinLimit) {
      if (subPath === "" || subPath === "index.html") {
        return { allowed: false, response: renderPasswordPage(record.slug, "ratelimit", siteKey) };
      }
      const headers = new Headers({
        "Content-Type": "text/plain; charset=utf-8",
        "Retry-After": "60",
      });
      applySecurityHeaders(headers, false);
      return {
        allowed: false,
        response: new Response("Too Many Requests", { status: 429, headers }),
      };
    }
  }

  // 未认证：根入口返回口令输入页，子资源直接 401
  if (subPath === "" || subPath === "index.html") {
    if (turnstile.state === "misconfigured") {
      return { allowed: false, response: renderTurnstileMisconfiguredResponse() };
    }
    return { allowed: false, response: renderPasswordPage(record.slug, false, siteKey) };
  }
  const headers = new Headers({ "Content-Type": "text/plain; charset=utf-8" });
  applySecurityHeaders(headers, false);
  return { allowed: false, response: new Response("Unauthorized", { status: 401, headers }) };
}
