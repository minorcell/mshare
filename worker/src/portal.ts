import { applySecurityHeaders } from "./gate.ts";

/**
 * 渲染极简管理 Portal（/），纯静态单页，由 ADMIN_TOKEN 登录保护。
 */
export function renderPortalPage(): Response {
  const html = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta name="robots" content="noindex, nofollow" />
  <title>mshare 管理后台</title>
  <style>
    :root { --bg:#f8f9fb; --surface:#fff; --border:#e4e4e7; --text:#18181b; --muted:#71717a; --mono:ui-monospace,Menlo,monospace; }
    * { box-sizing:border-box; margin:0; padding:0; }
    body { font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC",sans-serif; background:var(--bg); color:var(--text); min-height:100vh; }
    header { height:54px; background:var(--surface); border-bottom:1px solid var(--border); padding:0 24px; display:flex; align-items:center; justify-content:space-between; }
    header h1 { font-size:15px; font-weight:600; }
    main { max-width:1040px; margin:28px auto; padding:0 20px; }
    .card { background:var(--surface); border:1px solid var(--border); border-radius:10px; overflow:hidden; }
    .login { max-width:360px; margin:96px auto; padding:24px; }
    .login h2 { font-size:15px; margin-bottom:6px; }
    .login p { font-size:12.5px; color:var(--muted); margin-bottom:16px; }
    input { width:100%; padding:9px 11px; border:1px solid #d4d4d8; border-radius:6px; font-size:13px; margin-bottom:10px; }
    button { border:1px solid var(--border); background:var(--surface); color:var(--text); padding:5px 10px; border-radius:6px; font-size:12px; cursor:pointer; }
    button.primary { background:#18181b; color:#fff; border-color:#18181b; width:100%; padding:9px; font-size:13px; }
    button.danger { color:#dc2626; border-color:#fecaca; }
    button:hover { opacity:.86; }
    table { width:100%; border-collapse:collapse; font-size:13px; }
    th, td { text-align:left; padding:11px 14px; border-bottom:1px solid var(--border); }
    th { font-size:11.5px; color:var(--muted); background:#fafafa; font-weight:600; }
    tr:last-child td { border-bottom:none; }
    .mono { font-family:var(--mono); font-size:12px; }
    .badge { display:inline-block; padding:1px 7px; border-radius:99px; font-size:11px; font-weight:600; }
    .ok { background:#ecfdf5; color:#059669; }
    .off { background:#f4f4f5; color:#71717a; }
    .exp { background:#fef2f2; color:#dc2626; }
    .actions { display:flex; gap:6px; flex-wrap:wrap; }
    .empty { padding:36px; text-align:center; color:var(--muted); font-size:13px; }
  </style>
</head>
<body>
  <header>
    <h1>mshare 分享管理</h1>
    <div id="topActions" style="display:none;gap:8px;">
      <button onclick="loadShares()">刷新</button>
      <button onclick="logout()">退出</button>
    </div>
  </header>
  <main id="app"></main>
  <script>
    async function api(path, init = {}) {
      const res = await fetch("/api" + path, {
        credentials: "same-origin",
        ...init,
        headers: { "Content-Type": "application/json", ...(init.headers || {}) },
      });
      if (res.status === 401) { renderLogin(); throw new Error("unauthorized"); }
      return res.json();
    }
    function renderLogin(err = "") {
      document.getElementById("topActions").style.display = "none";
      document.getElementById("app").innerHTML = \`
        <form class="card login" onsubmit="doLogin(event)">
          <h2>管理员登录</h2>
          <p>请输入 ADMIN_TOKEN 管理所有受控分享链接。</p>
          \${err ? '<p style="color:#dc2626">' + err + '</p>' : ''}
          <input id="tok" type="password" placeholder="ADMIN_TOKEN" required autofocus />
          <button class="primary" type="submit">进入后台</button>
        </form>\`;
    }
    async function doLogin(e) {
      e.preventDefault();
      const token = document.getElementById("tok").value.trim();
      const res = await fetch("/api/auth/login", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token }),
      });
      if (!res.ok) { renderLogin("口令无效，请重试。"); return; }
      try { await loadShares(); } catch { renderLogin("口令无效，请重试。"); }
    }
    async function logout() {
      await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" }).catch(() => {});
      renderLogin();
    }
    async function copyLink(url, btn) {
      await navigator.clipboard.writeText(url);
      const old = btn.textContent; btn.textContent = "已复制";
      setTimeout(() => btn.textContent = old, 1200);
    }
    async function act(path, method, body) {
      await api(path, { method, body: body ? JSON.stringify(body) : undefined });
      await loadShares();
    }
    async function loadShares() {
      const { items } = await api("/shares");
      document.getElementById("topActions").style.display = "flex";
      if (!items.length) {
        document.getElementById("app").innerHTML = '<div class="card empty">暂无分享项，使用 mshare deploy 发布第一个页面。</div>';
        return;
      }
      const rows = items.map(it => {
        const status = !it.enabled ? '<span class="badge off">已下线</span>'
          : it.expired ? '<span class="badge exp">已过期</span>'
          : '<span class="badge ok">在线</span>';
        const exp = it.expiresAt ? new Date(it.expiresAt).toLocaleString() : "永久";
        return \`<tr>
          <td class="mono"><strong>\${it.slug}</strong></td>
          <td>\${status}</td>
          <td class="mono">\${it.mode}</td>
          <td>\${exp}</td>
          <td>\${it.visits}</td>
          <td class="actions">
            <button onclick="copyLink('\${it.shareUrl}', this)">复制链接</button>
            <button onclick="act('/shares/\${it.slug}', 'PATCH', { ttl: '7d', enabled: true })">续期 7 天</button>
            <button onclick="act('/shares/\${it.slug}', 'PATCH', { rotateToken: true })">换口令</button>
            <button onclick="act('/shares/\${it.slug}', 'PATCH', { enabled: \${!it.enabled} })">\${it.enabled ? '下线' : '启用'}</button>
            <button class="danger" onclick="if(confirm('彻底删除 \${it.slug}？')) act('/shares/\${it.slug}', 'DELETE')">删除</button>
          </td>
        </tr>\`;
      }).join("");
      document.getElementById("app").innerHTML = \`<div class="card"><table>
        <thead><tr><th>Slug</th><th>状态</th><th>模式</th><th>过期时间</th><th>访问</th><th>操作</th></tr></thead>
        <tbody>\${rows}</tbody></table></div>\`;
    }
    loadShares().catch(() => renderLogin());
  </script>
</body>
</html>`;
  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "X-Frame-Options": "DENY",
  });
  applySecurityHeaders(headers, false);
  return new Response(html, { status: 200, headers });
}
