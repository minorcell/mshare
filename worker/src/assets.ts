import type { R2BucketLike } from "./env.ts";
import { applySecurityHeaders } from "./gate.ts";
import { guessContentType } from "./mime.ts";
import { isIndexableShare, type ShareRecord } from "./share.ts";

export { guessContentType };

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

function etagMatches(ifNoneMatch: string | null, httpEtag: string | undefined): boolean {
  if (!ifNoneMatch || !httpEtag) return false;
  const normalizedTarget = httpEtag.replace(/^W\//, "");
  return ifNoneMatch
    .split(",")
    .map((part) => part.trim())
    .some((tag) => tag === "*" || tag.replace(/^W\//, "") === normalizedTarget);
}

/** Serve static asset from R2 with security headers, conditional ETag (304), and Range (206) support */
export async function serveAsset(
  bucket: R2BucketLike,
  record: ShareRecord,
  subPath: string,
  requestHeaders?: Headers,
): Promise<Response> {
  const target = subPath === "" || subPath.endsWith("/") ? `${subPath}index.html` : subPath;
  const hasRange = Boolean(requestHeaders?.has("Range"));
  const getOptions = requestHeaders
    ? { onlyIf: requestHeaders, ...(hasRange ? { range: requestHeaders } : {}) }
    : undefined;
  let obj = await bucket.get(buildR2Key(record.slug, record.activeRev, target), getOptions);
  let resolvedPath = target;

  // SPA fallback: serve index.html when static asset is missing
  if (!obj && record.spa && target !== "index.html") {
    obj = await bucket.get(buildR2Key(record.slug, record.activeRev, "index.html"), getOptions);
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
  const isIndexable = isIndexableShare(record);
  applySecurityHeaders(headers, isPublic, isIndexable);
  if (isPublic) {
    headers.set("Cache-Control", buildPublicCacheControl(resolvedPath, contentType));
  }
  if (obj.httpEtag) {
    headers.set("ETag", obj.httpEtag);
  }

  if (
    etagMatches(requestHeaders?.get("If-None-Match") ?? null, obj.httpEtag) ||
    obj.body === undefined
  ) {
    return new Response(null, { status: 304, headers });
  }

  if (
    hasRange &&
    obj.range &&
    typeof obj.range.offset === "number" &&
    typeof obj.range.length === "number" &&
    typeof obj.size === "number" &&
    obj.range.length > 0
  ) {
    const start = obj.range.offset;
    const end = start + obj.range.length - 1;
    headers.set("Accept-Ranges", "bytes");
    headers.set("Content-Range", `bytes ${start}-${end}/${obj.size}`);
    headers.set("Content-Length", String(obj.range.length));
    return new Response(obj.body as BodyInit | null, { status: 206, headers });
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
