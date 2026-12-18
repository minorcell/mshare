import { buildR2Key, deleteR2Prefix, guessContentType } from "./assets.ts";
import { sweepStaleAssets } from "./cleanup.ts";
import {
  decryptToken,
  encryptToken,
  randomToken,
  signAdminSession,
  timingSafeEqual,
  verifyAdminSession,
} from "./crypto.ts";
import type { Env } from "./env.ts";
import { checkRateLimit, getClientIp } from "./ratelimit.ts";
import {
  isExpired,
  isIndexableShare,
  normalizeDescription,
  parseTtlToExpiresAt,
  ShareStore,
  validateSlug,
  type ShareMode,
  type ShareRecord,
} from "./share.ts";
import { WORKER_VERSION } from "./version.ts";

/** 管理接口对外展示的分享项视图（包含解密后的口令与可直接复制的完整分享链接） */
export interface ShareAdminView {
  slug: string;
  description: string;
  activeRev: string;
  mode: ShareMode;
  token: string;
  shareUrl: string;
  expiresAt: string | null;
  enabled: boolean;
  expired: boolean;
  spa: boolean;
  indexable: boolean;
  visits: number;
  createdAt: string;
  updatedAt: string;
}

function jsonResponse(
  data: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex, nofollow",
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
      ...extraHeaders,
    },
  });
}

const ADMIN_SESSION_COOKIE = "mshare_admin_session";
const ADMIN_SESSION_TTL_SECONDS = 12 * 3600;

function extractBearer(request: Request): string {
  const h = request.headers.get("Authorization") ?? "";
  if (!h.startsWith("Bearer ")) return "";
  return h.slice("Bearer ".length).trim();
}

function extractAdminSessionCookie(request: Request): string {
  const raw = request.headers.get("Cookie") ?? "";
  for (const part of raw.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    const key = part.slice(0, idx).trim();
    if (key === ADMIN_SESSION_COOKIE) {
      return part.slice(idx + 1).trim();
    }
  }
  return "";
}

function buildAdminSessionCookie(value: string, maxAgeSeconds: number): string {
  return `${ADMIN_SESSION_COOKIE}=${value}; Path=/api; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSeconds}`;
}

function isSameOriginMutationAllowed(request: Request, origin: string): boolean {
  const reqOrigin = request.headers.get("Origin");
  if (reqOrigin !== null && reqOrigin !== origin) {
    return false;
  }
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  if (fetchSite !== null && fetchSite !== "same-origin" && fetchSite !== "none") {
    return false;
  }
  return true;
}

async function unauthorizedAdminResponse(request: Request, env: Env): Promise<Response> {
  const withinLimit = await checkRateLimit(
    env.API_AUTH_RATE_LIMITER,
    `api_auth:${getClientIp(request)}`,
  );
  if (!withinLimit) {
    return jsonResponse(
      { error: "rate_limited", message: "Too many requests. Please try again later." },
      429,
      {
        "Retry-After": "60",
      },
    );
  }
  return jsonResponse({ error: "unauthorized", message: "Invalid admin token." }, 401);
}

async function toAdminView(
  record: ShareRecord,
  store: ShareStore,
  origin: string,
  adminSecret: string,
  nowMs = Date.now(),
): Promise<ShareAdminView> {
  const [token, visits] = await Promise.all([
    record.mode === "public" || !record.encryptedToken
      ? Promise.resolve("")
      : decryptToken(record.encryptedToken, adminSecret),
    store.getVisits(record.slug, record.visits),
  ]);
  const baseUrl = `${origin}/${record.slug}/`;
  const shareUrl =
    record.mode === "token" && token ? `${baseUrl}?token=${encodeURIComponent(token)}` : baseUrl;

  return {
    slug: record.slug,
    description: record.description ?? "",
    activeRev: record.activeRev,
    mode: record.mode,
    token,
    shareUrl,
    expiresAt: record.expiresAt,
    enabled: record.enabled,
    expired: isExpired(record, nowMs),
    spa: record.spa,
    indexable: isIndexableShare(record),
    visits,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function isValidMode(mode: unknown): mode is ShareMode {
  return mode === "token" || mode === "password" || mode === "public";
}

function resolveShareOrigin(env: Env, fallbackOrigin: string): string {
  const configured = (env.SHARE_ORIGIN ?? "").trim().replace(/\/+$/, "");
  return configured || fallbackOrigin;
}

/** Return true when DISABLE_UPDATE_CHECK is set to "true" or "1". */
export function isUpdateCheckDisabled(env: Pick<Env, "DISABLE_UPDATE_CHECK">): boolean {
  const raw = (env.DISABLE_UPDATE_CHECK ?? "").trim().toLowerCase();
  return raw === "true" || raw === "1";
}

/** 处理 /api/* 全部管理请求 */
export async function handleAdminRequest(
  request: Request,
  env: Env,
  nowMs = Date.now(),
): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.slice("/api".length);

  // POST /api/auth/login: check rate limit before verifying ADMIN_TOKEN and issuing HttpOnly cookie
  if (request.method === "POST" && path === "/auth/login") {
    if (!isSameOriginMutationAllowed(request, url.origin)) {
      return jsonResponse({ error: "forbidden", message: "Cross-origin request rejected." }, 403);
    }
    const withinLimit = await checkRateLimit(
      env.API_AUTH_RATE_LIMITER,
      `api_auth:${getClientIp(request)}`,
    );
    if (!withinLimit) {
      return jsonResponse(
        { error: "rate_limited", message: "Too many requests. Please try again later." },
        429,
        {
          "Retry-After": "60",
        },
      );
    }
    let token = "";
    try {
      const body = (await request.json()) as { token?: unknown };
      if (typeof body?.token === "string") {
        token = body.token.trim();
      }
    } catch {
      return jsonResponse({ error: "invalid_input", message: "Invalid request body." }, 400);
    }
    if (!timingSafeEqual(token, env.ADMIN_TOKEN)) {
      return jsonResponse({ error: "unauthorized", message: "Invalid admin token." }, 401);
    }
    const expiresAtMs = nowMs + ADMIN_SESSION_TTL_SECONDS * 1000;
    const sessionValue = await signAdminSession(env.ADMIN_TOKEN, env.ADMIN_SECRET, expiresAtMs);
    return jsonResponse({ ok: true, expiresAt: new Date(expiresAtMs).toISOString() }, 200, {
      "Set-Cookie": buildAdminSessionCookie(sessionValue, ADMIN_SESSION_TTL_SECONDS),
    });
  }

  // POST /api/auth/logout：清除 Admin 会话 Cookie
  if (request.method === "POST" && path === "/auth/logout") {
    if (!isSameOriginMutationAllowed(request, url.origin)) {
      return jsonResponse({ error: "forbidden", message: "Cross-origin request rejected." }, 403);
    }
    return jsonResponse({ ok: true }, 200, {
      "Set-Cookie": buildAdminSessionCookie("", 0),
    });
  }

  const bearer = extractBearer(request);
  const authedByBearer = timingSafeEqual(bearer, env.ADMIN_TOKEN);
  let authedByCookie = false;
  if (!authedByBearer) {
    const cookieVal = extractAdminSessionCookie(request);
    if (cookieVal) {
      authedByCookie = await verifyAdminSession(
        cookieVal,
        env.ADMIN_TOKEN,
        env.ADMIN_SECRET,
        nowMs,
      );
    }
  }

  if (!authedByBearer && !authedByCookie) {
    return unauthorizedAdminResponse(request, env);
  }

  // Cookie 鉴权的写操作必须通过同源检查，防止跨站请求伪造
  if (authedByCookie && request.method !== "GET" && request.method !== "HEAD") {
    if (!isSameOriginMutationAllowed(request, url.origin)) {
      return jsonResponse({ error: "forbidden", message: "Cross-origin request rejected." }, 403);
    }
  }

  const store = new ShareStore(env.SHARES_KV);
  const shareOrigin = resolveShareOrigin(env, url.origin);

  // GET /api/meta: authenticated runtime metadata (version + update-check opt-out)
  if (request.method === "GET" && path === "/meta") {
    return jsonResponse({
      workerVersion: WORKER_VERSION,
      updateCheckDisabled: isUpdateCheckDisabled(env),
    });
  }

  // POST /api/cleanup：手动触发过期与孤儿 R2 对象清理
  if (request.method === "POST" && path === "/cleanup") {
    const summary = await sweepStaleAssets(env, { nowMs });
    return jsonResponse({ ok: true, ...summary });
  }

  // GET /api/shares
  if (request.method === "GET" && path === "/shares") {
    const records = await store.list();
    const items = await Promise.all(
      records.map((r) => toAdminView(r, store, shareOrigin, env.ADMIN_SECRET, nowMs)),
    );
    return jsonResponse({
      items,
      workerVersion: WORKER_VERSION,
      updateCheckDisabled: isUpdateCheckDisabled(env),
    });
  }

  // PUT /api/shares/:slug/revisions/:rev/files/:filePath...
  const uploadMatch = /^\/shares\/([^/]+)\/revisions\/([^/]+)\/files\/(.+)$/.exec(path);
  if (request.method === "PUT" && uploadMatch) {
    const [, slug, rev, relPath] = uploadMatch;
    if (!validateSlug(slug) || !/^[a-zA-Z0-9_-]{1,40}$/.test(rev) || relPath.includes("..")) {
      return jsonResponse({ error: "invalid_input", message: "Invalid upload parameters." }, 400);
    }
    const contentType = request.headers.get("Content-Type") || guessContentType(relPath);
    const key = buildR2Key(slug, rev, relPath);
    const rawContentLength = request.headers.get("Content-Length");
    const parsedLength = rawContentLength !== null ? Number(rawContentLength) : Number.NaN;
    const hasKnownLength = Number.isInteger(parsedLength) && parsedLength >= 0;
    let size: number;
    if (request.body && hasKnownLength) {
      const uploaded = (await env.ASSETS_R2.put(key, request.body, {
        httpMetadata: { contentType },
      })) as { size?: number } | null | undefined;
      size = typeof uploaded?.size === "number" ? uploaded.size : parsedLength;
    } else {
      const body = await request.arrayBuffer();
      await env.ASSETS_R2.put(key, body, {
        httpMetadata: { contentType },
      });
      size = body.byteLength;
    }
    return jsonResponse({ ok: true, key, size });
  }

  // POST /api/shares/:slug/commit
  const commitMatch = /^\/shares\/([^/]+)\/commit$/.exec(path);
  if (request.method === "POST" && commitMatch) {
    const slug = commitMatch[1];
    if (!validateSlug(slug)) {
      return jsonResponse(
        {
          error: "invalid_slug",
          message: "Slug must contain only lowercase letters, numbers, and hyphens.",
        },
        400,
      );
    }
    const body = (await request.json()) as {
      rev?: string;
      description?: unknown;
      mode?: ShareMode;
      ttl?: string;
      spa?: boolean;
      indexable?: boolean;
      token?: string;
      rotateToken?: boolean;
    };
    if (!body.rev || !/^[a-zA-Z0-9_-]{1,40}$/.test(body.rev)) {
      return jsonResponse({ error: "invalid_rev", message: "Missing or invalid revision." }, 400);
    }
    const existing = await store.get(slug);
    let description = existing?.description ?? "";
    if (body.description !== undefined) {
      try {
        description = normalizeDescription(body.description);
      } catch (err) {
        return jsonResponse({ error: "invalid_description", message: (err as Error).message }, 400);
      }
    }
    const mode: ShareMode = body.mode ?? existing?.mode ?? "token";
    if (!isValidMode(mode)) {
      return jsonResponse(
        { error: "invalid_mode", message: "Mode must be one of: token, password, public." },
        400,
      );
    }
    if (body.indexable !== undefined && typeof body.indexable !== "boolean") {
      return jsonResponse(
        { error: "invalid_indexable", message: "indexable must be a boolean" },
        400,
      );
    }
    if (body.indexable === true && mode !== "public") {
      return jsonResponse(
        { error: "invalid_indexable", message: "indexable is only allowed for public shares" },
        400,
      );
    }
    const indexable = mode === "public" ? (body.indexable ?? existing?.indexable ?? false) : false;

    let expiresAt: string | null;
    try {
      if (body.ttl !== undefined) {
        expiresAt = parseTtlToExpiresAt(body.ttl, nowMs);
      } else if (existing) {
        expiresAt = existing.expiresAt;
      } else {
        expiresAt = parseTtlToExpiresAt("7d", nowMs);
      }
    } catch (err) {
      return jsonResponse({ error: "invalid_ttl", message: (err as Error).message }, 400);
    }

    let encryptedToken = "";
    if (mode !== "public") {
      if (body.token) {
        encryptedToken = await encryptToken(body.token, env.ADMIN_SECRET);
      } else if (!body.rotateToken && existing?.encryptedToken) {
        encryptedToken = existing.encryptedToken;
      } else {
        encryptedToken = await encryptToken(randomToken(), env.ADMIN_SECRET);
      }
    }

    const nowIso = new Date(nowMs).toISOString();
    const record: ShareRecord = {
      slug,
      description,
      activeRev: body.rev,
      mode,
      encryptedToken,
      expiresAt,
      enabled: true,
      spa: body.spa ?? existing?.spa ?? false,
      indexable,
      visits: existing?.visits ?? 0,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };
    await store.put(record);
    return jsonResponse(await toAdminView(record, store, shareOrigin, env.ADMIN_SECRET, nowMs));
  }

  // POST /api/shares/:slug/revoke
  const revokeMatch = /^\/shares\/([^/]+)\/revoke$/.exec(path);
  if (request.method === "POST" && revokeMatch) {
    const record = await store.get(revokeMatch[1]);
    if (!record) return jsonResponse({ error: "not_found", message: "Share not found." }, 404);
    record.enabled = false;
    record.updatedAt = new Date(nowMs).toISOString();
    await store.put(record);
    return jsonResponse(await toAdminView(record, store, shareOrigin, env.ADMIN_SECRET, nowMs));
  }

  // GET / PATCH / DELETE /api/shares/:slug
  const itemMatch = /^\/shares\/([^/]+)$/.exec(path);
  if (itemMatch) {
    const slug = itemMatch[1];
    const record = await store.get(slug);
    if (!record) return jsonResponse({ error: "not_found", message: "Share not found." }, 404);

    if (request.method === "GET") {
      return jsonResponse(await toAdminView(record, store, shareOrigin, env.ADMIN_SECRET, nowMs));
    }

    if (request.method === "PATCH") {
      const body = (await request.json()) as {
        description?: unknown;
        mode?: ShareMode;
        ttl?: string;
        enabled?: boolean;
        spa?: boolean;
        indexable?: boolean;
        rotateToken?: boolean;
        token?: string;
      };
      if (body.description !== undefined) {
        try {
          record.description = normalizeDescription(body.description);
        } catch (err) {
          return jsonResponse(
            { error: "invalid_description", message: (err as Error).message },
            400,
          );
        }
      }
      if (body.mode !== undefined && !isValidMode(body.mode)) {
        return jsonResponse(
          { error: "invalid_mode", message: "Mode must be one of: token, password, public." },
          400,
        );
      }
      if (body.indexable !== undefined && typeof body.indexable !== "boolean") {
        return jsonResponse(
          { error: "invalid_indexable", message: "indexable must be a boolean" },
          400,
        );
      }
      const nextMode = body.mode ?? record.mode;
      if (body.indexable === true && nextMode !== "public") {
        return jsonResponse(
          { error: "invalid_indexable", message: "indexable is only allowed for public shares" },
          400,
        );
      }
      if (body.ttl !== undefined) {
        try {
          record.expiresAt = parseTtlToExpiresAt(body.ttl, nowMs);
        } catch (err) {
          return jsonResponse({ error: "invalid_ttl", message: (err as Error).message }, 400);
        }
      }
      record.mode = nextMode;
      if (body.enabled !== undefined) record.enabled = body.enabled;
      if (body.spa !== undefined) record.spa = body.spa;
      if (record.mode !== "public") {
        record.indexable = false;
      } else if (body.indexable !== undefined) {
        record.indexable = body.indexable;
      }

      if (record.mode === "public") {
        record.encryptedToken = "";
      } else if (body.token) {
        record.encryptedToken = await encryptToken(body.token, env.ADMIN_SECRET);
      } else if (body.rotateToken || !record.encryptedToken) {
        record.encryptedToken = await encryptToken(randomToken(), env.ADMIN_SECRET);
      }

      record.updatedAt = new Date(nowMs).toISOString();
      await store.put(record);
      return jsonResponse(await toAdminView(record, store, shareOrigin, env.ADMIN_SECRET, nowMs));
    }

    if (request.method === "DELETE") {
      const deletedFiles = await deleteR2Prefix(env.ASSETS_R2, `releases/${slug}/`);
      await store.delete(slug);
      return jsonResponse({ ok: true, slug, deletedFiles });
    }
  }

  return jsonResponse({ error: "not_found", message: "Endpoint not found." }, 404);
}
