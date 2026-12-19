import { handleAdminRequest } from "./admin.ts";
import { buildR2Key, serveAsset } from "./assets.ts";
import { sweepStaleAssets } from "./cleanup.ts";
import type { Env, WaitUntilContext } from "./env.ts";
import { applySecurityHeaders, evaluateGate } from "./gate.ts";
import { renderGatewayPage, renderPortalPage, servePortalAsset } from "./portal.ts";
import { checkRateLimit, getClientIp } from "./ratelimit.ts";
import { isExpired, isIndexableShare, ShareStore, validateSlug } from "./share.ts";
import { isBrandingHidden, prefersHtml, renderStatusPage } from "./status.ts";
import { resolveTurnstileConfig } from "./turnstile.ts";

function normalizeHost(host?: string): string {
  return (host ?? "").trim().toLowerCase();
}

function notFoundResponse(): Response {
  const headers = new Headers({ "Content-Type": "text/plain; charset=utf-8" });
  applySecurityHeaders(headers, false);
  return new Response("Not Found", { status: 404, headers });
}

/** Build dynamic robots.txt: allow only active, non-expired, indexable public slugs on share host */
async function renderRobotsTxt(env: Env, isAdminHost: boolean, nowMs: number): Promise<Response> {
  const headers = new Headers({
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "public, max-age=60",
  });
  if (isAdminHost) {
    return new Response("User-agent: *\nDisallow: /\n", { status: 200, headers });
  }
  const store = new ShareStore(env.SHARES_KV);
  const records = await store.list();
  const allowed = records
    .filter((r) => isIndexableShare(r) && r.enabled && !isExpired(r, nowMs))
    .map((r) => r.slug)
    .toSorted((a, b) => a.localeCompare(b));
  const lines = ["User-agent: *"];
  for (const slug of allowed) {
    lines.push(`Allow: /${slug}/`);
  }
  lines.push("Disallow: /");
  return new Response(`${lines.join("\n")}\n`, { status: 200, headers });
}

/** Build dynamic /llms.txt listing only active, indexable public shares that contain llms.txt */
async function renderRootLlmsTxt(
  env: Env,
  origin: string,
  isAdminHost: boolean,
  nowMs: number,
): Promise<Response> {
  if (isAdminHost) {
    return notFoundResponse();
  }
  const store = new ShareStore(env.SHARES_KV);
  const records = await store.list();
  const candidates = records
    .filter((r) => isIndexableShare(r) && r.enabled && !isExpired(r, nowMs))
    .toSorted((a, b) => a.slug.localeCompare(b.slug));

  const checks = await Promise.all(
    candidates.map(async (r) => {
      const key = buildR2Key(r.slug, r.activeRev, "llms.txt");
      const page = await env.ASSETS_R2.list({ prefix: key });
      return page.objects.some((o) => o.key === key) ? r.slug : null;
    }),
  );
  const slugs = checks.filter((s): s is string => s !== null);
  if (slugs.length === 0) {
    return notFoundResponse();
  }

  const lines = [
    "# Public Shares",
    "",
    "> LLM-friendly index of public, indexable shares hosted on this mshare gateway.",
    "",
    "## Available llms.txt endpoints",
    "",
    ...slugs.map((slug) => `- [/${slug}/](${origin}/${slug}/llms.txt)`),
  ];
  const headers = new Headers({
    "Content-Type": "text/plain; charset=utf-8",
    "Cache-Control": "public, max-age=60",
  });
  applySecurityHeaders(headers, true, true);
  return new Response(`${lines.join("\n")}\n`, { status: 200, headers });
}

/**
 * Worker unified request entrypoint:
 * - /                Admin Portal (restricted to ADMIN_HOST when configured)
 * - /api/*           Admin API for CLI & Portal (restricted to ADMIN_HOST when configured)
 * - /healthz         Health check
 * - /robots.txt      Dynamic crawler rules (indexable public slugs only on share host)
 * - /llms.txt        Dynamic LLM index (indexable public slugs with llms.txt only on share host)
 * - /<slug>          308 redirect to /<slug>/ (blocked on ADMIN_HOST)
 * - /<slug>/*        Controlled static share serving (blocked on ADMIN_HOST)
 */
export async function handleFetch(
  request: Request,
  env: Env,
  nowMs = Date.now(),
  fetchFn?: typeof fetch,
  ctx?: WaitUntilContext,
): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname;

  if (pathname === "/healthz") {
    return new Response(JSON.stringify({ status: "ok" }), {
      status: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }

  const adminHost = normalizeHost(env.ADMIN_HOST);
  const isAdminHost = adminHost !== "" && url.hostname.toLowerCase() === adminHost;
  const hideBranding = isBrandingHidden(env);

  if (pathname === "/robots.txt") {
    return renderRobotsTxt(env, isAdminHost, nowMs);
  }

  if (pathname === "/llms.txt") {
    return renderRootLlmsTxt(env, url.origin, isAdminHost, nowMs);
  }

  const isAdminRoute =
    pathname === "/" || pathname.startsWith("/api/") || pathname.startsWith("/_portal/");

  if (adminHost !== "") {
    if (isAdminRoute && !isAdminHost) {
      if (pathname === "/") {
        return renderGatewayPage(hideBranding);
      }
      return notFoundResponse();
    }
    if (!isAdminRoute && isAdminHost) {
      return notFoundResponse();
    }
  }

  if (pathname === "/") {
    return renderPortalPage();
  }

  if (pathname.startsWith("/_portal/")) {
    return servePortalAsset(pathname) ?? notFoundResponse();
  }

  if (pathname.startsWith("/api/")) {
    return handleAdminRequest(request, env, nowMs);
  }

  // 解析路径型分享入口：/<slug> 或 /<slug>/<subPath>
  const trimmed = pathname.slice(1);
  const slashIdx = trimmed.indexOf("/");
  if (slashIdx === -1) {
    if (!validateSlug(trimmed)) {
      return notFoundResponse();
    }
    // Normalize bare /<slug> to /<slug>/; use non-cacheable 302 when query params (e.g. ?token=) are present
    const headers = new Headers({ Location: `/${trimmed}/${url.search}` });
    applySecurityHeaders(headers, false);
    return new Response(null, {
      status: url.search ? 302 : 308,
      headers,
    });
  }

  const slug = trimmed.slice(0, slashIdx);
  const subPath = trimmed.slice(slashIdx + 1);
  const store = new ShareStore(env.SHARES_KV);
  const record = validateSlug(slug) ? await store.get(slug) : null;

  if (!record) {
    const withinLimit = await checkRateLimit(env.MISS_RATE_LIMITER, `miss:${getClientIp(request)}`);
    if (!withinLimit) {
      const headers = new Headers({
        "Content-Type": "text/plain; charset=utf-8",
        "Retry-After": "60",
      });
      applySecurityHeaders(headers, false);
      return new Response("Too Many Requests", { status: 429, headers });
    }
    if (prefersHtml(request)) {
      return renderStatusPage("not_found", hideBranding);
    }
    const headers = new Headers({ "Content-Type": "text/plain; charset=utf-8" });
    applySecurityHeaders(headers, false);
    return new Response("Not Found", { status: 404, headers });
  }

  const gate = await evaluateGate(request, record, subPath, env.ADMIN_SECRET, nowMs, {
    unlockRateLimiter: env.UNLOCK_RATE_LIMITER,
    turnstile: resolveTurnstileConfig(env),
    fetchFn,
    hideBranding,
  });
  if (!gate.allowed) {
    return gate.response;
  }

  // 访问根入口时在独立 KV key 上累加访问次数，避免读路径覆写主记录
  if (subPath === "" || subPath === "index.html") {
    // KV only takes one write per second per key, so this can fail when a share gets busy
    const counted = store.incrementVisits(record.slug, record.visits).catch((err: unknown) => {
      console.warn("visit count failed", record.slug, err);
    });
    if (ctx) {
      ctx.waitUntil(counted);
    } else {
      await counted;
    }
  }

  return serveAsset(env.ASSETS_R2, record, subPath, request.headers);
}

export async function handleScheduled(env: Env, nowMs = Date.now()): Promise<void> {
  await sweepStaleAssets(env, { nowMs });
}

export default {
  fetch(request: Request, env: Env, ctx?: WaitUntilContext): Promise<Response> {
    return handleFetch(request, env, undefined, undefined, ctx);
  },
  scheduled(_controller: unknown, env: Env): Promise<void> {
    return handleScheduled(env);
  },
};
