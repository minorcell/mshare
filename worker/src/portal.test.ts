import { describe, expect, it } from "vitest";
import { renderGatewayPage, renderPortalPage } from "./portal.ts";

const CJK_REGEX = /[\u4e00-\u9fff]/;
const LOGO_URL = "https://raw.githubusercontent.com/minorcell/mshare/main/assets/logo.png";

describe("portal", () => {
  it("returns 200 English HTML Admin Portal with full security headers and official logo", async () => {
    const res = renderPortalPage();

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Strict-Transport-Security")).toBe(
      "max-age=31536000; includeSubDomains",
    );
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");

    const html = await res.text();
    expect(html).toContain('<html lang="en">');
    expect(html).toContain("<title>mshare — Admin Portal</title>");
    expect(html).toContain('<meta name="robots" content="noindex, nofollow" />');
    expect(html).toContain("ADMIN_TOKEN");
    expect(html).toContain("loginForm");
    expect(html).toContain(LOGO_URL);
    expect(html).toContain('rel="icon"');
    expect(html).toContain('class="brand-logo"');
    expect(html).not.toContain('<div class="brand-mark">m</div>');
    expect(html).not.toContain("brand-mark");
    expect(CJK_REGEX.test(html)).toBe(false);
    expect(/\{\{[^}]+\}\}/.test(html)).toBe(false);
  });

  it("renders minimal Nginx-style gateway landing page with full security headers and no admin portal leaks", async () => {
    const res = renderGatewayPage();

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    expect(res.headers.get("X-Frame-Options")).toBe("DENY");
    expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
    expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Strict-Transport-Security")).toBe(
      "max-age=31536000; includeSubDomains",
    );
    expect(res.headers.get("Cache-Control")).toBe("private, no-store");
    expect(res.headers.get("Set-Cookie")).toBeNull();

    const html = await res.text();
    expect(html).toContain('<html lang="en">');
    expect(html).toContain("<title>mshare gateway</title>");
    expect(html).toContain('<meta name="robots" content="noindex, nofollow" />');
    expect(html).toContain("mshare gateway");
    expect(html).toContain("Powered by");
    expect(html).toContain("https://github.com/minorcell/mshare");
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain(LOGO_URL);
    expect(html).not.toContain("loginForm");
    expect(html).not.toContain("/api/auth/login");
    expect(html).not.toContain("ADMIN_TOKEN");
    expect(html).not.toContain("Admin Portal");
    expect(html).not.toContain("<script");
    expect(CJK_REGEX.test(html)).toBe(false);
    expect(/\{\{[^}]+\}\}/.test(html)).toBe(false);
  });

  it("uses HttpOnly cookie session endpoints and never stores auth tokens in Web Storage or Authorization headers", async () => {
    const html = await renderPortalPage().text();

    // Must not reference sessionStorage, legacy token keys, or Bearer auth headers
    expect(html).not.toContain("sessionStorage");
    expect(html).not.toContain("mshare_admin_token");
    expect(html).not.toContain("Bearer ");
    expect(html).not.toContain("Authorization");

    // localStorage is permitted ONLY for UI theme preference (mshare_theme), never for tokens
    const localStorageMatches = html.match(/localStorage\.[a-zA-Z]+\([^)]*\)/g) ?? [];
    expect(localStorageMatches.length).toBeGreaterThan(0);
    for (const call of localStorageMatches) {
      expect(call).toMatch(/^localStorage\.(getItem|setItem)\("mshare_theme"/);
    }

    // Must use same-origin credentialed session and cleanup API endpoints
    expect(html).toContain("/api/auth/login");
    expect(html).toContain("/api/auth/logout");
    expect(html).toContain('fetch("/api" + path');
    expect(html).toContain('api("/cleanup"');
    expect(html).toContain('credentials: "same-origin"');
  });

  it("includes Light/Dark theme toggle and HTML escaping helper for dynamic table rendering", async () => {
    const html = await renderPortalPage().text();

    expect(html).toContain("data-theme");
    expect(html).toContain('html[data-theme="dark"]');
    expect(html).toContain("toggleTheme");
    expect(html).toContain("function escapeHtml(str)");
    expect(html).toContain("escapeHtml(it.slug)");
    expect(html).toContain("escapeHtml(it.activeRev)");
    expect(html).toContain("escapeHtml(it.mode)");
  });
});
