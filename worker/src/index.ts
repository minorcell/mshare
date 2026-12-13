import { handleAdminRequest } from "./admin.ts";
import { serveAsset } from "./assets.ts";
import { sweepStaleAssets } from "./cleanup.ts";
import type { Env } from "./env.ts";
import { applySecurityHeaders, evaluateGate } from "./gate.ts";
import { renderPortalPage } from "./portal.ts";
import { checkRateLimit, getClientIp } from "./ratelimit.ts";
import { ShareStore } from "./share.ts";
import { resolveTurnstileConfig } from "./turnstile.ts";

/**
 * Worker 统一请求入口：
 * - /                简易管理 Portal
 * - /api/*           管理接口（CLI 与 Portal 共用）
 * - /healthz         健康检查
 * - /robots.txt      禁止爬虫收录
 * - /<slug>          308 重定向到 /<slug>/（保留查询参数，确保相对路径资源正常解析）
 * - /<slug>/*        受控静态分享访问
 */
export async function handleFetch(
  request: Request,
  env: Env,
  nowMs = Date.now(),
  fetchFn?: typeof fetch,
): Promise<Response> {
  const url = new URL(request.url);
  const pathname = url.pathname;

  if (pathname === "/") {
    return renderPortalPage();
  }

  if (pathname === "/healthz") {
    return new Response(JSON.stringify({ status: "ok" }), {
      status: 200,
      headers: { "Content-Type": "application/json; charset=utf-8" },
    });
  }

  if (pathname === "/robots.txt") {
    return new Response("User-agent: *\nDisallow: /\n", {
      status: 200,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  if (pathname.startsWith("/api/")) {
    return handleAdminRequest(request, env, nowMs);
  }

  // 解析路径型分享入口：/<slug> 或 /<slug>/<subPath>
  const trimmed = pathname.slice(1);
  const slashIdx = trimmed.indexOf("/");
  if (slashIdx === -1) {
    // 缺少尾斜杠时 308 补齐（保留 ?token=...），避免 HTML 相对路径错位
    return new Response(null, {
      status: 308,
      headers: { Location: `/${trimmed}/${url.search}` },
    });
  }

  const slug = trimmed.slice(0, slashIdx);
  const subPath = trimmed.slice(slashIdx + 1);
  const store = new ShareStore(env.SHARES_KV);
  const record = await store.get(slug);

  if (!record) {
    const withinLimit = await checkRateLimit(env.MISS_RATE_LIMITER, `miss:${getClientIp(request)}`);
    const headers = new Headers({ "Content-Type": "text/plain; charset=utf-8" });
    applySecurityHeaders(headers, false);
    if (!withinLimit) {
      headers.set("Retry-After", "60");
      return new Response("Too Many Requests", { status: 429, headers });
    }
    return new Response("Not Found", { status: 404, headers });
  }

  const gate = await evaluateGate(request, record, subPath, env.ADMIN_SECRET, nowMs, {
    unlockRateLimiter: env.UNLOCK_RATE_LIMITER,
    turnstile: resolveTurnstileConfig(env),
    fetchFn,
  });
  if (!gate.allowed) {
    return gate.response;
  }

  // 访问根入口时在独立 KV key 上累加访问次数，避免读路径覆写主记录
  if (subPath === "" || subPath === "index.html") {
    await store.incrementVisits(record.slug, record.visits);
  }

  return serveAsset(env.ASSETS_R2, record, subPath);
}

export async function handleScheduled(env: Env, nowMs = Date.now()): Promise<void> {
  await sweepStaleAssets(env, { nowMs });
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleFetch(request, env);
  },
  scheduled(_controller: unknown, env: Env): Promise<void> {
    return handleScheduled(env);
  },
};
