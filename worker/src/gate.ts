import { decryptToken, signShareSession, timingSafeEqual, verifyShareSession } from "./crypto.ts";
import type { RateLimiter } from "./env.ts";
import { checkRateLimit, getClientIp } from "./ratelimit.ts";
import { isExpired, type ShareRecord } from "./share.ts";
import {
  applySecurityHeaders,
  MSHARE_FAVICON_TAG,
  MSHARE_LOGO_URL,
  MSHARE_SITE_URL,
  prefersHtml,
  renderStatusPage,
} from "./status.ts";
import {
  TURNSTILE_UNLOCK_ACTION,
  verifyTurnstileToken,
  type TurnstileConfig,
} from "./turnstile.ts";
import gateHtmlTemplate from "./ui/gate.html";

export { applySecurityHeaders };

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

/** Render the standalone English password unlock page (with optional Turnstile and opt-out branding) */
export function renderPasswordPage(
  slug: string,
  reason: boolean | PasswordPageReason = false,
  turnstileSiteKey?: string,
  hideBranding = false,
): Response {
  const normalized: PasswordPageReason =
    reason === true ? "invalid" : reason === false ? "none" : reason;
  const { status, message } = PASSWORD_PAGE_ERRORS[normalized];
  const safeSlug = escapeHtmlAttr(slug);
  const faviconTag = hideBranding ? "" : MSHARE_FAVICON_TAG;
  const brandBlock = hideBranding
    ? '<div class="brand"><span class="brand-icon" aria-hidden="true"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg></span><span>Private Preview</span></div>'
    : `<a class="brand" href="${MSHARE_SITE_URL}" target="_blank" rel="noopener noreferrer"><img class="brand-logo" src="${MSHARE_LOGO_URL}" alt="mshare" /><span>mshare</span></a>`;
  const footerBlock = hideBranding
    ? ""
    : `<footer class="attribution">Shared with <a href="${MSHARE_SITE_URL}" target="_blank" rel="noopener noreferrer">mshare</a> · <a href="${MSHARE_SITE_URL}" target="_blank" rel="noopener noreferrer">Host your own &rarr;</a></footer>`;
  const turnstileScript = turnstileSiteKey
    ? '\n  <script src="https://challenges.cloudflare.com/turnstile/v0/api.js" async defer></script>'
    : "";
  const errorBlock = message ? `\n    <div class="err">${message}</div>` : "";
  const turnstileWidget = turnstileSiteKey
    ? `\n    <div class="cf-turnstile" data-sitekey="${escapeHtmlAttr(turnstileSiteKey)}" data-action="${TURNSTILE_UNLOCK_ACTION}" data-theme="auto"></div>`
    : "";

  const replacements: Record<string, string> = {
    SLUG: safeSlug,
    FAVICON_TAG: faviconTag,
    BRAND_BLOCK: brandBlock,
    FOOTER_BLOCK: footerBlock,
    TURNSTILE_SCRIPT: turnstileScript,
    ERROR_BLOCK: errorBlock,
    TURNSTILE_WIDGET: turnstileWidget,
  };
  const html = gateHtmlTemplate.replace(
    /\{\{(SLUG|FAVICON_TAG|BRAND_BLOCK|FOOTER_BLOCK|TURNSTILE_SCRIPT|ERROR_BLOCK|TURNSTILE_WIDGET)\}\}/g,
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
  hideBranding?: boolean;
}

/**
 * Unified share access gate: checks revocation, expiration, POST /<slug>/_unlock
 * (rate limit + optional Turnstile), ?token=, and signed HttpOnly session cookie.
 */
export async function evaluateGate(
  request: Request,
  record: ShareRecord,
  subPath: string,
  adminSecret: string,
  nowMs = Date.now(),
  options: GateOptions = {},
): Promise<GateResult> {
  const hideBranding = options.hideBranding === true;

  if (!record.enabled) {
    if (prefersHtml(request)) {
      return { allowed: false, response: renderStatusPage("revoked", hideBranding) };
    }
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
    if (prefersHtml(request)) {
      return { allowed: false, response: renderStatusPage("expired", hideBranding) };
    }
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
      return {
        allowed: false,
        response: renderPasswordPage(record.slug, "ratelimit", siteKey, hideBranding),
      };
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
        return {
          allowed: false,
          response: renderPasswordPage(record.slug, "captcha", siteKey, hideBranding),
        };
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
    return {
      allowed: false,
      response: renderPasswordPage(record.slug, "invalid", siteKey, hideBranding),
    };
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
        return {
          allowed: false,
          response: renderPasswordPage(record.slug, "ratelimit", siteKey, hideBranding),
        };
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
      return {
        allowed: false,
        response: renderPasswordPage(record.slug, "invalid", siteKey, hideBranding),
      };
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
        return {
          allowed: false,
          response: renderPasswordPage(record.slug, "ratelimit", siteKey, hideBranding),
        };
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

  // Unauthenticated: render unlock gate for entry path; return 401 plain text for subresources
  if (subPath === "" || subPath === "index.html") {
    if (turnstile.state === "misconfigured") {
      return { allowed: false, response: renderTurnstileMisconfiguredResponse() };
    }
    return {
      allowed: false,
      response: renderPasswordPage(record.slug, false, siteKey, hideBranding),
    };
  }
  const headers = new Headers({ "Content-Type": "text/plain; charset=utf-8" });
  applySecurityHeaders(headers, false);
  return { allowed: false, response: new Response("Unauthorized", { status: 401, headers }) };
}
