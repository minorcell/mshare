import type { R2BucketLike } from "./env.ts";
import { applySecurityHeaders } from "./gate.ts";
import type { ShareRecord } from "./share.ts";

const CONTENT_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  css: "text/css; charset=utf-8",
  js: "application/javascript; charset=utf-8",
  mjs: "application/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  ico: "image/x-icon",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  woff2: "font/woff2",
};

/** 按文件扩展名推断 Content-Type */
export function guessContentType(filePath: string): string {
  const dot = filePath.lastIndexOf(".");
  if (dot === -1) return "application/octet-stream";
  const ext = filePath.slice(dot + 1).toLowerCase();
  return CONTENT_TYPES[ext] ?? "application/octet-stream";
}

/** 构造 R2 对象键：releases/<slug>/<rev>/<relativePath> */
export function buildR2Key(slug: string, rev: string, relativePath: string): string {
  return `releases/${slug}/${rev}/${relativePath}`;
}

const HASHED_ASSET_RE = /[.-][0-9a-f]{8,}\.[a-z0-9]+$/i;

/** 计算 public 模式的 Cache-Control：HTML 每次回源校验，带内容哈希的资源长缓存，其余短缓存 */
export function buildPublicCacheControl(resolvedPath: string, contentType: string): string {
  if (contentType.toLowerCase().startsWith("text/html")) {
    return "public, max-age=0, must-revalidate";
  }
  if (HASHED_ASSET_RE.test(resolvedPath)) {
    return "public, max-age=31536000, immutable";
  }
  return "public, max-age=300";
}

/** 从 R2 读取静态资源并附加统一安全头 */
export async function serveAsset(
  bucket: R2BucketLike,
  record: ShareRecord,
  subPath: string,
): Promise<Response> {
  const target = subPath === "" || subPath.endsWith("/") ? `${subPath}index.html` : subPath;
  let obj = await bucket.get(buildR2Key(record.slug, record.activeRev, target));
  let resolvedPath = target;

  // SPA 回退：未命中静态资源时返回 index.html
  if (!obj && record.spa && target !== "index.html") {
    obj = await bucket.get(buildR2Key(record.slug, record.activeRev, "index.html"));
    resolvedPath = "index.html";
  }

  if (!obj) {
    const headers = new Headers({ "Content-Type": "text/plain; charset=utf-8" });
    applySecurityHeaders(headers, record.mode === "public");
    return new Response("Not Found", { status: 404, headers });
  }

  const contentType = obj.httpMetadata?.contentType ?? guessContentType(resolvedPath);
  const headers = new Headers({ "Content-Type": contentType });
  const isPublic = record.mode === "public";
  applySecurityHeaders(headers, isPublic);
  if (isPublic) {
    headers.set("Cache-Control", buildPublicCacheControl(resolvedPath, contentType));
  }
  return new Response(obj.body as BodyInit | null, { status: 200, headers });
}

/** 递归删除 R2 中指定前缀下的全部对象 */
export async function deleteR2Prefix(
  bucket: R2BucketLike,
  prefix: string,
  cursor?: string,
): Promise<number> {
  const page = await bucket.list({ prefix, cursor });
  const keys = page.objects.map((o) => o.key);
  let deleted = 0;
  if (keys.length > 0) {
    await bucket.delete(keys);
    deleted += keys.length;
  }
  if (!page.truncated) return deleted;
  return deleted + (await deleteR2Prefix(bucket, prefix, page.cursor));
}
