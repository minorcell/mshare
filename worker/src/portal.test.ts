import { describe, expect, it } from "vitest";
import { renderPortalPage } from "./portal.ts";

describe("portal", () => {
  it("返回 200 HTML 管理页面并附带完整安全响应头", async () => {
    const res = renderPortalPage();

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");

    const html = await res.text();
    expect(html).toContain("mshare 分享管理");
    expect(html).toContain("/_admin/api");
    expect(html).toContain("ADMIN_TOKEN");
  });
});
