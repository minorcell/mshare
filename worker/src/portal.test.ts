import { describe, expect, it } from "vitest";
import { renderPortalPage } from "./portal.ts";

describe("portal", () => {
  it("返回 200 HTML 管理页面并附带完整安全响应头", async () => {
    const res = renderPortalPage();

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");

    const html = await res.text();
    expect(html).toContain("mshare 分享管理");
    expect(html).toContain("/api");
    expect(html).toContain("ADMIN_TOKEN");
  });

  it("使用 HttpOnly Cookie 会话接口，不在浏览器存储或请求头中暴露管理员口令", async () => {
    const html = await renderPortalPage().text();

    expect(html).not.toContain("sessionStorage");
    expect(html).not.toContain("localStorage");
    expect(html).not.toContain("mshare_admin_token");
    expect(html).not.toContain("Bearer ");

    expect(html).toContain("/api/auth/login");
    expect(html).toContain("/api/auth/logout");
    expect(html).toContain('credentials: "same-origin"');
  });
});
