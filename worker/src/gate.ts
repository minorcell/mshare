import { decryptToken, timingSafeEqual } from "./crypto.ts";
import { isExpired, type ShareRecord } from "./share.ts";

/** 按 slug 隔离的 Cookie 名称 */
export function cookieNameFor(slug: string): string {
  return `mshare_t_${slug.replace(/-/g, "_")}`;
}

/** 从 Cookie 请求头中解析指定键的值 */
export function parseCookie(header: string | null, name: string): string {
  if (!header) return "";
  for (const part of header.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return "";
}

/** 构造按 /<slug>/ 作用域隔离的安全 Cookie 头 */
export function buildAuthCookie(slug: string, token: string): string {
  return `${cookieNameFor(slug)}=${encodeURIComponent(token)}; Path=/${slug}/; HttpOnly; Secure; SameSite=Lax; Max-Age=604800`;
}

/** 为受保护响应统一附加防索引、防缓存、防嗅探与 HSTS 安全响应头 */
export function applySecurityHeaders(headers: Headers, isPublic: boolean): void {
  headers.set("X-Robots-Tag", "noindex, nofollow");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  if (!isPublic) {
    headers.set("Cache-Control", "private, no-store");
  }
}

/** 渲染极简口令输入页面 */
export function renderPasswordPage(slug: string, invalid: boolean): Response {
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex, nofollow" />
  <title>访问验证 - ${slug}</title>
  <style>
    body { margin:0; height:100vh; display:flex; align-items:center; justify-content:center;
      font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif;
      background:#f8f9fb; color:#18181b; }
    .box { width:340px; background:#fff; border:1px solid #e4e4e7; border-radius:10px;
      padding:24px; box-shadow:0 4px 16px rgba(0,0,0,.05); }
    h1 { font-size:15px; margin:0 0 6px; }
    p { font-size:12.5px; color:#71717a; margin:0 0 16px; line-height:1.5; }
    input { width:100%; box-sizing:border-box; padding:9px 11px; border:1px solid #d4d4d8;
      border-radius:6px; font-size:13px; margin-bottom:10px; }
    button { width:100%; padding:9px; border:none; border-radius:6px; background:#18181b;
      color:#fff; font-size:13px; font-weight:500; cursor:pointer; }
    .err { font-size:12px; color:#dc2626; margin-bottom:10px; }
  </style>
</head>
<body>
  <form class="box" method="POST" action="/${slug}/_unlock">
    <h1>访问受限（${slug}）</h1>
    <p>请输入分享口令以继续查看。</p>
    ${invalid ? '<div class="err">口令不正确，请重试。</div>' : ""}
    <input type="password" name="token" placeholder="输入访问口令" autofocus required />
    <button type="submit">进入查看</button>
  </form>
</body>
</html>`;
  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "X-Frame-Options": "DENY",
  });
  applySecurityHeaders(headers, false);
  return new Response(html, { status: 401, headers });
}

export type GateResult = { allowed: true } | { allowed: false; response: Response };

/**
 * 统一访问控制入口：检查启停、过期时间、POST /<slug>/_unlock、?token= 与 Cookie。
 */
export async function evaluateGate(
  request: Request,
  record: ShareRecord,
  subPath: string,
  adminSecret: string,
  nowMs = Date.now(),
): Promise<GateResult> {
  if (!record.enabled) {
    const headers = new Headers({ "Content-Type": "text/plain; charset=utf-8" });
    applySecurityHeaders(headers, false);
    return { allowed: false, response: new Response("该分享已下线", { status: 410, headers }) };
  }

  if (isExpired(record, nowMs)) {
    const headers = new Headers({ "Content-Type": "text/plain; charset=utf-8" });
    applySecurityHeaders(headers, false);
    return { allowed: false, response: new Response("该分享已过期", { status: 410, headers }) };
  }

  if (record.mode === "public") {
    return { allowed: true };
  }

  const expected = await decryptToken(record.encryptedToken, adminSecret);
  const url = new URL(request.url);

  // 处理口令表单提交：POST /<slug>/_unlock
  if (request.method === "POST" && subPath === "_unlock") {
    const form = await request.formData();
    const submitted = String(form.get("token") ?? "");
    if (timingSafeEqual(submitted, expected)) {
      const headers = new Headers({
        Location: `/${record.slug}/`,
        "Set-Cookie": buildAuthCookie(record.slug, expected),
      });
      applySecurityHeaders(headers, false);
      return { allowed: false, response: new Response(null, { status: 302, headers }) };
    }
    return { allowed: false, response: renderPasswordPage(record.slug, true) };
  }

  // token 模式支持 ?token=... 直达并写 Cookie 后重定向到干净路径
  if (record.mode === "token") {
    const queryToken = url.searchParams.get("token");
    if (queryToken !== null) {
      if (timingSafeEqual(queryToken, expected)) {
        url.searchParams.delete("token");
        const headers = new Headers({
          Location: url.pathname + url.search,
          "Set-Cookie": buildAuthCookie(record.slug, expected),
        });
        applySecurityHeaders(headers, false);
        return { allowed: false, response: new Response(null, { status: 302, headers }) };
      }
      return { allowed: false, response: renderPasswordPage(record.slug, true) };
    }
  }

  // 已种下对应 slug Cookie 则放行
  const cookieToken = parseCookie(request.headers.get("Cookie"), cookieNameFor(record.slug));
  if (timingSafeEqual(cookieToken, expected)) {
    return { allowed: true };
  }

  // 未认证：根入口返回口令输入页，子资源直接 401
  if (subPath === "" || subPath === "index.html") {
    return { allowed: false, response: renderPasswordPage(record.slug, false) };
  }
  const headers = new Headers({ "Content-Type": "text/plain; charset=utf-8" });
  applySecurityHeaders(headers, false);
  return { allowed: false, response: new Response("Unauthorized", { status: 401, headers }) };
}
