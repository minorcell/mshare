import { describe, expect, it } from "vitest";
import { renderGatewayPage, renderPortalPage, servePortalAsset } from "./portal.ts";

const CJK_REGEX = /[\u4e00-\u9fff]/;
const LOGO_URL = "https://raw.githubusercontent.com/minorcell/mshare/main/assets/logo.png";

function assertPortalSecurityHeaders(res: Response): void {
  expect(res.headers.get("X-Frame-Options")).toBe("DENY");
  expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
  expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(res.headers.get("Strict-Transport-Security")).toBe("max-age=31536000; includeSubDomains");
  expect(res.headers.get("Cache-Control")).toBe("private, no-store");
}

describe("portal", () => {
  it("returns 200 English HTML Admin Portal with full security headers, official logo, pinned SRI CDN assets, and split /_portal/* references", async () => {
    const res = renderPortalPage();

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    assertPortalSecurityHeaders(res);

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

    // Local split portal assets
    expect(html).toContain('href="/_portal/styles.css"');
    expect(html).toContain('src="/_portal/api.js"');
    expect(html).toContain('src="/_portal/app.js"');

    // Pinned CDN dependencies (Pico CSS, Lucide, Alpine.js) with SRI integrity and crossorigin="anonymous"
    const cdnTags = [
      ...html.matchAll(
        /<(?:link|script)\b[^>]*https:\/\/(?:cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net)\/[^>]*>/g,
      ),
    ].map((m) => m[0]);
    expect(cdnTags).toHaveLength(3);
    expect(cdnTags.some((tag) => tag.includes("picocss/2.1.1/pico.min.css"))).toBe(true);
    expect(cdnTags.some((tag) => tag.includes("lucide@0.469.0/dist/umd/lucide.min.js"))).toBe(true);
    expect(cdnTags.some((tag) => tag.includes("alpinejs/3.14.9/cdn.min.js"))).toBe(true);
    for (const tag of cdnTags) {
      expect(tag).toMatch(/integrity="sha384-[A-Za-z0-9+/=]+"/);
      expect(tag).toContain('crossorigin="anonymous"');
    }
  });

  it("serves split portal CSS and JS assets with exact Content-Type, full security headers, and zero CJK characters", async () => {
    const cases = [
      {
        path: "/_portal/styles.css",
        contentType: "text/css; charset=utf-8",
        marker: 'html[data-theme="dark"]',
      },
      {
        path: "/_portal/api.js",
        contentType: "application/javascript; charset=utf-8",
        marker: "MsharePortalApi",
      },
      {
        path: "/_portal/app.js",
        contentType: "application/javascript; charset=utf-8",
        marker: "msharePortal",
      },
    ];

    for (const entry of cases) {
      const res = servePortalAsset(entry.path);
      expect(res, `expected response for ${entry.path}`).not.toBeNull();
      expect(res!.status).toBe(200);
      expect(res!.headers.get("Content-Type")).toBe(entry.contentType);
      assertPortalSecurityHeaders(res!);

      // eslint-disable-next-line no-await-in-loop -- Sequential assertion over 3 static assets
      const body = await res!.text();
      expect(body.length).toBeGreaterThan(0);
      expect(body).toContain(entry.marker);
      expect(CJK_REGEX.test(body)).toBe(false);
    }

    expect(servePortalAsset("/_portal/unknown.js")).toBeNull();
    expect(servePortalAsset("/_portal/")).toBeNull();
    expect(servePortalAsset("/styles.css")).toBeNull();
  });

  it("renders minimal Nginx-style gateway landing page with full security headers and no admin portal leaks", async () => {
    const res = renderGatewayPage();

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    assertPortalSecurityHeaders(res);
    expect(res.headers.get("Set-Cookie")).toBeNull();

    const html = await res.text();
    expect(html).toContain('<html lang="en">');
    expect(html).toContain("<title>mshare gateway</title>");
    expect(html).toContain('<meta name="robots" content="noindex, nofollow" />');
    expect(html).toContain("mshare gateway");
    expect(html).toContain("Powered by");
    expect(html).toContain("https://share.minorcell.dev/mshare/");
    expect(html).toContain("https://github.com/minorcell/mshare");
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain(LOGO_URL);
    expect(html).not.toContain("loginForm");
    expect(html).not.toContain("/api/auth/login");
    expect(html).not.toContain("/_portal/");
    expect(html).not.toContain("ADMIN_TOKEN");
    expect(html).not.toContain("Admin Portal");
    expect(html).not.toContain("<script");
    expect(CJK_REGEX.test(html)).toBe(false);
    expect(/\{\{[^}]+\}\}/.test(html)).toBe(false);
  });

  it("renders white-label gateway landing page without mshare branding when hideBranding is true", async () => {
    const res = renderGatewayPage(true);

    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
    assertPortalSecurityHeaders(res);

    const html = await res.text();
    expect(html).toContain("<title>Static Sharing Gateway</title>");
    expect(html).toContain("<h1>Static Sharing Gateway</h1>");
    expect(html).toContain("Open a direct share link to view content.");
    expect(html).not.toContain("mshare");
    expect(html).not.toContain(LOGO_URL);
    expect(html).not.toContain('rel="icon"');
    expect(html).not.toContain("<footer");
    expect(/\{\{[^}]+\}\}/.test(html)).toBe(false);
  });

  it("enforces HttpOnly cookie auth, zero Web Storage tokens, zero raw innerHTML, and atomic upload flow across split portal sources", async () => {
    const [html, apiJs, appJs] = await Promise.all([
      renderPortalPage().text(),
      servePortalAsset("/_portal/api.js")!.text(),
      servePortalAsset("/_portal/app.js")!.text(),
    ]);

    for (const [name, source] of [
      ["index.html", html],
      ["api.portal.js", apiJs],
      ["app.portal.js", appJs],
    ] as const) {
      expect(source, `${name} must not use sessionStorage`).not.toContain("sessionStorage");
      expect(source, `${name} must not reference legacy mshare_admin_token`).not.toContain(
        "mshare_admin_token",
      );
      expect(source, `${name} must not use Bearer auth`).not.toContain("Bearer ");
      expect(source, `${name} must not set Authorization headers`).not.toContain("Authorization");
      expect(source, `${name} must not assign raw innerHTML`).not.toContain("innerHTML");
    }

    // localStorage is permitted ONLY for non-secret UI state (theme + update-check cache/dismiss)
    const combined = `${html}\n${apiJs}\n${appJs}`;
    expect(combined).not.toContain("localStorage[");
    const localStorageMatches = combined.match(/localStorage\.[a-zA-Z]+\([^)]*\)/g) ?? [];
    expect(localStorageMatches.length).toBeGreaterThan(0);
    for (const call of localStorageMatches) {
      expect(call).toMatch(
        /^localStorage\.(getItem|setItem)\(\s*"(mshare_theme|mshare_update_check_v1|mshare_dismissed_update_version)"/,
      );
    }

    // Same-origin credentialed session, cleanup, and atomic revision upload + commit flow
    expect(apiJs).toContain("/api/auth/login");
    expect(apiJs).toContain("/api/auth/logout");
    expect(apiJs).toContain('fetch("/api" + path');
    expect(apiJs).toContain('api("/cleanup"');
    expect(apiJs).toContain('credentials: "same-origin"');
    expect(apiJs).toContain('method: "PUT"');
    expect(apiJs).toContain('"/revisions/"');
    expect(apiJs).toContain('"/files/"');
    expect(apiJs).toContain('"/commit"');
    expect(apiJs).toContain('method: "POST"');
  });

  it("includes accessible switches, Manage drawer, expiration presets, rotation confirmation, passcode reveal/copy, drag-and-drop modal, and removes legacy +7d button", async () => {
    const [html, css, apiJs, appJs] = await Promise.all([
      renderPortalPage().text(),
      servePortalAsset("/_portal/styles.css")!.text(),
      servePortalAsset("/_portal/api.js")!.text(),
      servePortalAsset("/_portal/app.js")!.text(),
    ]);

    // Theme support
    expect(html).toContain("data-theme");
    expect(css).toContain('html[data-theme="dark"]');
    expect(html).toContain("toggleTheme()");
    expect(appJs).toContain("toggleTheme:");

    // Accessible role="switch" toggles
    const switchMatches = html.match(/role="switch"/g) ?? [];
    expect(switchMatches.length).toBeGreaterThanOrEqual(4);

    // Manage drawer with expiration preset selector (keep, 24h, 7d, 30d, never)
    expect(html).toContain('aria-label="Manage share"');
    expect(html).toContain("openDrawer(item)");
    expect(html).toContain("savePolicy()");
    expect(html).toContain('id="drawerTtl"');
    expect(html).toContain('data-ttl="keep"');
    expect(html).toContain('data-ttl="24h"');
    expect(html).toContain('data-ttl="7d"');
    expect(html).toContain('data-ttl="30d"');
    expect(html).toContain('data-ttl="never"');

    // Rotation confirmation and passcode reveal/copy
    expect(html).toContain("confirmRotate");
    expect(html).toContain("executeRotate()");
    expect(appJs).toContain("rotateToken: true");
    expect(html).toContain("revealPasscode");
    expect(html).toContain("copyText(");

    // Drag-and-drop New Share modal with folder selection
    expect(html).toContain('aria-label="Publish new share"');
    expect(html).toContain("handleDrop($event)");
    expect(html).toContain("webkitdirectory");
    expect(html).toContain("openUploadModal(");
    expect(html).toContain("startUpload()");
    expect(appJs).toContain("handleDrop:");

    // Legacy misleading +7d quick-action button is completely removed
    expect(html).not.toContain("+7d");
    expect(apiJs).not.toContain("+7d");
    expect(appJs).not.toContain("+7d");
  });

  it("includes share description fields, search filter, and commit/patch wiring in Portal HTML, CSS, and JS", async () => {
    const [html, css, apiJs, appJs] = await Promise.all([
      renderPortalPage().text(),
      servePortalAsset("/_portal/styles.css")!.text(),
      servePortalAsset("/_portal/api.js")!.text(),
      servePortalAsset("/_portal/app.js")!.text(),
    ]);

    // Search filter and table description display
    expect(html).toContain('placeholder="Filter by slug or description..."');
    expect(html).toContain('aria-label="Filter shares by slug or description"');
    expect(html).toContain('class="slug-desc"');
    expect(css).toContain(".slug-desc");

    // Drawer and upload modal description inputs
    expect(html).toContain('id="drawerDescription"');
    expect(html).toContain('x-model="draft.description"');
    expect(html).toContain('id="uploadDescription"');
    expect(html).toContain('x-model="uploadDescription"');

    // Description search, dirty tracking, PATCH, and commit wiring
    expect(appJs).toContain("it.description");
    expect(appJs).toContain("this.draft.description");
    expect(appJs).toContain("description: this.draft.description");
    expect(appJs).toContain("this.uploadDescription");
    expect(appJs).toContain("this.uploadPresetSlug");
    expect(apiJs).toContain("options.description !== undefined");
    expect(apiJs).toContain("commitPayload.description = options.description");
  });

  it("includes version awareness pill, upgrade guide modal, 24h cache, and DISABLE_UPDATE_CHECK opt-out", async () => {
    const [html, css, appJs] = await Promise.all([
      renderPortalPage().text(),
      servePortalAsset("/_portal/styles.css")!.text(),
      servePortalAsset("/_portal/app.js")!.text(),
    ]);

    expect(html).toContain("update-pill");
    expect(html).toContain("openUpgradeModal()");
    expect(html).toContain("Update Available");
    expect(html).toContain("dismissUpdate()");
    expect(html).toContain("npm install -g @minorcell/mshare@latest");
    expect(html).toContain("git pull origin main && pnpm install && pnpm deploy:worker");

    expect(css).toContain(".update-pill");
    expect(css).toContain(".upgrade-ver-row");

    expect(appJs).toContain("updateCheckDisabled");
    expect(appJs).toContain("checkForUpdates:");
    expect(appJs).toContain("https://api.github.com/repos/minorcell/mshare/releases/latest");
    expect(appJs).toContain("mshare_update_check_v1");
    expect(appJs).toContain("mshare_dismissed_update_version");
  });

  it("uses in-place icon feedback for copy/refresh/toggle loading states and sorts revoked shares below active shares", async () => {
    const [html, css, appJs] = await Promise.all([
      renderPortalPage().text(),
      servePortalAsset("/_portal/styles.css")!.text(),
      servePortalAsset("/_portal/app.js")!.text(),
    ]);

    // In-place icon wrappers, checkmark feedback, and spin animation
    expect(css).toContain(".ms-icon-wrap");
    expect(css).toContain(".ms-icon-ok");
    expect(css).toContain(".ms-spin");
    expect(html).toContain('data-lucide="loader-2"');
    expect(html).toContain('data-lucide="check"');
    expect(html).toContain("isCopied('row:' + item.slug)");
    expect(html).toContain("isBusy(item.slug)");

    // Evaluate portal script in a minimal window stub to verify sorting and in-place state logic
    const stubWindow: Record<string, unknown> = {
      location: { host: "admin.example.com" },
      MsharePortalApi: {
        patchShare: async (slug: string, payload: { enabled?: boolean }) => ({
          slug,
          enabled: payload.enabled ?? true,
          expired: false,
          updatedAt: "2026-12-24T10:00:00.000Z",
        }),
      },
    };
    const stubDocument = {
      documentElement: {
        getAttribute: () => "light",
        setAttribute: () => {},
      },
    };
    const initPortal = new Function(
      "window",
      "document",
      `${appJs}\nreturn window.msharePortal;`,
    ) as (w: Record<string, unknown>, d: typeof stubDocument) => () => Record<string, unknown>;
    const factory = initPortal(stubWindow, stubDocument);
    const state = factory() as {
      items: Array<{
        slug: string;
        enabled: boolean;
        expired: boolean;
        updatedAt: string;
        description?: string;
      }>;
      filteredItems: Array<{ slug: string }>;
      toastVisible: boolean;
      busySlugs: Record<string, boolean>;
      toggleEnabled: (
        item: { slug: string; enabled: boolean; expired: boolean; updatedAt: string },
        ev?: { target: { checked: boolean } },
      ) => Promise<void>;
      $nextTick: (fn: () => void) => void;
    };
    state.$nextTick = () => {};

    state.items = [
      {
        slug: "revoked-newest",
        enabled: false,
        expired: false,
        updatedAt: "2026-12-24T09:00:00.000Z",
      },
      {
        slug: "active-older",
        enabled: true,
        expired: false,
        updatedAt: "2026-12-20T09:00:00.000Z",
      },
      {
        slug: "expired-mid",
        enabled: true,
        expired: true,
        updatedAt: "2026-12-23T09:00:00.000Z",
      },
      {
        slug: "active-newer",
        enabled: true,
        expired: false,
        updatedAt: "2026-12-22T09:00:00.000Z",
      },
      {
        slug: "revoked-older",
        enabled: false,
        expired: false,
        updatedAt: "2026-12-21T09:00:00.000Z",
      },
    ];

    // Active (newest first) -> Expired -> Revoked (newest first)
    expect(state.filteredItems.map((item) => item.slug)).toEqual([
      "active-newer",
      "active-older",
      "expired-mid",
      "revoked-newest",
      "revoked-older",
    ]);

    // Toggling an active share to revoked moves it to the revoked section without popping a toast
    const target = state.items.find((item) => item.slug === "active-newer")!;
    const mockEvent = { target: { checked: false } };
    await state.toggleEnabled(target, mockEvent);
    expect(state.toastVisible).toBe(false);
    expect(state.busySlugs["active-newer"]).toBeUndefined();
    expect(state.filteredItems.map((item) => item.slug)).toEqual([
      "active-older",
      "expired-mid",
      "active-newer",
      "revoked-newest",
      "revoked-older",
    ]);
  });
});
