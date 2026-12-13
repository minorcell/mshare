import { buildR2Key, deleteR2Prefix, guessContentType } from "./assets.ts";
import { decryptToken, encryptToken, randomHex, timingSafeEqual } from "./crypto.ts";
import type { Env } from "./env.ts";
import { checkRateLimit, getClientIp } from "./ratelimit.ts";
import {
  isExpired,
  parseTtlToExpiresAt,
  ShareStore,
  validateSlug,
  type ShareMode,
  type ShareRecord,
} from "./share.ts";

/** 管理接口对外展示的分享项视图（包含解密后的口令与可直接复制的完整分享链接） */
export interface ShareAdminView {
  slug: string;
  activeRev: string;
  mode: ShareMode;
  token: string;
  shareUrl: string;
  expiresAt: string | null;
  enabled: boolean;
  expired: boolean;
  spa: boolean;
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

function extractBearer(request: Request): string {
  const h = request.headers.get("Authorization") ?? "";
  if (!h.startsWith("Bearer ")) return "";
  return h.slice("Bearer ".length).trim();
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
    activeRev: record.activeRev,
    mode: record.mode,
    token,
    shareUrl,
    expiresAt: record.expiresAt,
    enabled: record.enabled,
    expired: isExpired(record, nowMs),
    spa: record.spa,
    visits,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function isValidMode(mode: unknown): mode is ShareMode {
  return mode === "token" || mode === "password" || mode === "public";
}

/** 处理 /api/* 全部管理请求 */
export async function handleAdminRequest(
  request: Request,
  env: Env,
  nowMs = Date.now(),
): Promise<Response> {
  const bearer = extractBearer(request);
  if (!timingSafeEqual(bearer, env.ADMIN_TOKEN)) {
    const withinLimit = await checkRateLimit(
      env.API_AUTH_RATE_LIMITER,
      `api_auth:${getClientIp(request)}`,
    );
    if (!withinLimit) {
      return jsonResponse({ error: "rate_limited", message: "请求过于频繁，请稍后再试" }, 429, {
        "Retry-After": "60",
      });
    }
    return jsonResponse({ error: "unauthorized", message: "管理员口令无效" }, 401);
  }

  const url = new URL(request.url);
  const path = url.pathname.slice("/api".length);
  const store = new ShareStore(env.SHARES_KV);

  // GET /api/shares
  if (request.method === "GET" && path === "/shares") {
    const records = await store.list();
    const items = await Promise.all(
      records.map((r) => toAdminView(r, store, url.origin, env.ADMIN_SECRET, nowMs)),
    );
    return jsonResponse({ items });
  }

  // PUT /api/shares/:slug/revisions/:rev/files/:filePath...
  const uploadMatch = /^\/shares\/([^/]+)\/revisions\/([^/]+)\/files\/(.+)$/.exec(path);
  if (request.method === "PUT" && uploadMatch) {
    const [, slug, rev, relPath] = uploadMatch;
    if (!validateSlug(slug) || !/^[a-zA-Z0-9_-]{1,40}$/.test(rev) || relPath.includes("..")) {
      return jsonResponse({ error: "invalid_input", message: "参数不合法" }, 400);
    }
    const contentType = request.headers.get("Content-Type") || guessContentType(relPath);
    const body = await request.arrayBuffer();
    await env.ASSETS_R2.put(buildR2Key(slug, rev, relPath), body, {
      httpMetadata: { contentType },
    });
    return jsonResponse({ ok: true, key: buildR2Key(slug, rev, relPath), size: body.byteLength });
  }

  // POST /api/shares/:slug/commit
  const commitMatch = /^\/shares\/([^/]+)\/commit$/.exec(path);
  if (request.method === "POST" && commitMatch) {
    const slug = commitMatch[1];
    if (!validateSlug(slug)) {
      return jsonResponse(
        { error: "invalid_slug", message: "slug 仅支持小写字母、数字和短横线" },
        400,
      );
    }
    const body = (await request.json()) as {
      rev?: string;
      mode?: ShareMode;
      ttl?: string;
      spa?: boolean;
      token?: string;
      rotateToken?: boolean;
    };
    if (!body.rev || !/^[a-zA-Z0-9_-]{1,40}$/.test(body.rev)) {
      return jsonResponse({ error: "invalid_rev", message: "缺少合法版本号 rev" }, 400);
    }
    const existing = await store.get(slug);
    const mode: ShareMode = body.mode ?? existing?.mode ?? "token";
    if (!isValidMode(mode)) {
      return jsonResponse(
        { error: "invalid_mode", message: "mode 仅支持 token / password / public" },
        400,
      );
    }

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
        encryptedToken = await encryptToken(randomHex(12), env.ADMIN_SECRET);
      }
    }

    const nowIso = new Date(nowMs).toISOString();
    const record: ShareRecord = {
      slug,
      activeRev: body.rev,
      mode,
      encryptedToken,
      expiresAt,
      enabled: true,
      spa: body.spa ?? existing?.spa ?? false,
      visits: existing?.visits ?? 0,
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };
    await store.put(record);
    return jsonResponse(await toAdminView(record, store, url.origin, env.ADMIN_SECRET, nowMs));
  }

  // POST /api/shares/:slug/revoke
  const revokeMatch = /^\/shares\/([^/]+)\/revoke$/.exec(path);
  if (request.method === "POST" && revokeMatch) {
    const record = await store.get(revokeMatch[1]);
    if (!record) return jsonResponse({ error: "not_found", message: "分享项不存在" }, 404);
    record.enabled = false;
    record.updatedAt = new Date(nowMs).toISOString();
    await store.put(record);
    return jsonResponse(await toAdminView(record, store, url.origin, env.ADMIN_SECRET, nowMs));
  }

  // GET / PATCH / DELETE /api/shares/:slug
  const itemMatch = /^\/shares\/([^/]+)$/.exec(path);
  if (itemMatch) {
    const slug = itemMatch[1];
    const record = await store.get(slug);
    if (!record) return jsonResponse({ error: "not_found", message: "分享项不存在" }, 404);

    if (request.method === "GET") {
      return jsonResponse(await toAdminView(record, store, url.origin, env.ADMIN_SECRET, nowMs));
    }

    if (request.method === "PATCH") {
      const body = (await request.json()) as {
        mode?: ShareMode;
        ttl?: string;
        enabled?: boolean;
        spa?: boolean;
        rotateToken?: boolean;
        token?: string;
      };
      if (body.mode !== undefined) {
        if (!isValidMode(body.mode)) {
          return jsonResponse({ error: "invalid_mode", message: "mode 不合法" }, 400);
        }
        record.mode = body.mode;
      }
      if (body.ttl !== undefined) {
        try {
          record.expiresAt = parseTtlToExpiresAt(body.ttl, nowMs);
        } catch (err) {
          return jsonResponse({ error: "invalid_ttl", message: (err as Error).message }, 400);
        }
      }
      if (body.enabled !== undefined) record.enabled = body.enabled;
      if (body.spa !== undefined) record.spa = body.spa;

      if (record.mode === "public") {
        record.encryptedToken = "";
      } else if (body.token) {
        record.encryptedToken = await encryptToken(body.token, env.ADMIN_SECRET);
      } else if (body.rotateToken || !record.encryptedToken) {
        record.encryptedToken = await encryptToken(randomHex(12), env.ADMIN_SECRET);
      }

      record.updatedAt = new Date(nowMs).toISOString();
      await store.put(record);
      return jsonResponse(await toAdminView(record, store, url.origin, env.ADMIN_SECRET, nowMs));
    }

    if (request.method === "DELETE") {
      const deletedFiles = await deleteR2Prefix(env.ASSETS_R2, `releases/${slug}/`);
      await store.delete(slug);
      return jsonResponse({ ok: true, slug, deletedFiles });
    }
  }

  return jsonResponse({ error: "not_found", message: "接口不存在" }, 404);
}
