import { describe, expect, it } from "vitest";
import {
  isBrandingHidden,
  MSHARE_LOGO_URL,
  MSHARE_SITE_URL,
  prefersHtml,
  renderStatusPage,
  type VisitorStatusKind,
} from "./status.ts";

const CJK_REGEX = /[\u4e00-\u9fff]/;
const PLACEHOLDER_REGEX = /\{\{[^}]+\}\}/;

function assertStatusHtmlSecurityHeaders(res: Response, expectClearSiteData: boolean): void {
  expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
  expect(res.headers.get("X-Frame-Options")).toBe("DENY");
  expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
  expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
  expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
  expect(res.headers.get("Strict-Transport-Security")).toBe("max-age=31536000; includeSubDomains");
  expect(res.headers.get("Cache-Control")).toBe("private, no-store");
  expect(res.headers.get("Clear-Site-Data")).toBe(
    expectClearSiteData ? '"cache", "storage"' : null,
  );
}

describe("status & branding helpers", () => {
  describe("isBrandingHidden", () => {
    it("returns true only for truthy HIDE_BRANDING strings ('true', '1', case-insensitive)", () => {
      expect(isBrandingHidden(undefined)).toBe(false);
      expect(isBrandingHidden({})).toBe(false);
      expect(isBrandingHidden({ HIDE_BRANDING: "" })).toBe(false);
      expect(isBrandingHidden({ HIDE_BRANDING: "false" })).toBe(false);
      expect(isBrandingHidden({ HIDE_BRANDING: "0" })).toBe(false);
      expect(isBrandingHidden({ HIDE_BRANDING: "yes" })).toBe(false);
      expect(isBrandingHidden({ HIDE_BRANDING: "true" })).toBe(true);
      expect(isBrandingHidden({ HIDE_BRANDING: " TRUE " })).toBe(true);
      expect(isBrandingHidden({ HIDE_BRANDING: "1" })).toBe(true);
    });
  });

  describe("prefersHtml", () => {
    it("returns true only for GET/HEAD browser document requests accepting text/html", () => {
      const browserGet = new Request("https://share.example.com/demo/", {
        method: "GET",
        headers: {
          Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          "Sec-Fetch-Dest": "document",
        },
      });
      expect(prefersHtml(browserGet)).toBe(true);

      const browserHead = new Request("https://share.example.com/demo/", {
        method: "HEAD",
        headers: { Accept: "TEXT/HTML" },
      });
      expect(prefersHtml(browserHead)).toBe(true);

      const postRequest = new Request("https://share.example.com/demo/_unlock", {
        method: "POST",
        headers: { Accept: "text/html" },
      });
      expect(prefersHtml(postRequest)).toBe(false);

      const curlDefault = new Request("https://share.example.com/demo/", {
        headers: { Accept: "*/*" },
      });
      expect(prefersHtml(curlDefault)).toBe(false);

      const noAccept = new Request("https://share.example.com/demo/");
      expect(prefersHtml(noAccept)).toBe(false);

      const subresourceScript = new Request("https://share.example.com/demo/app.js", {
        headers: {
          Accept: "text/html,*/*",
          "Sec-Fetch-Dest": "script",
        },
      });
      expect(prefersHtml(subresourceScript)).toBe(false);
    });
  });

  describe("renderStatusPage", () => {
    it("renders branded HTML status pages for expired (410), revoked (410), and not_found (404)", async () => {
      const cases: Array<{
        kind: VisitorStatusKind;
        status: number;
        badge: string;
        heading: string;
        clearSiteData: boolean;
      }> = [
        {
          kind: "expired",
          status: 410,
          badge: "410 · EXPIRED",
          heading: "Share expired",
          clearSiteData: true,
        },
        {
          kind: "revoked",
          status: 410,
          badge: "410 · REVOKED",
          heading: "Share unavailable",
          clearSiteData: true,
        },
        {
          kind: "not_found",
          status: 404,
          badge: "404 · NOT FOUND",
          heading: "Share not found",
          clearSiteData: false,
        },
      ];

      await Promise.all(
        cases.map(async (tc) => {
          const res = renderStatusPage(tc.kind);
          expect(res.status).toBe(tc.status);
          assertStatusHtmlSecurityHeaders(res, tc.clearSiteData);

          const html = await res.text();
          expect(html).toContain('<html lang="en">');
          expect(html).toContain(`<title>${tc.heading} — mshare</title>`);
          expect(html).toContain(tc.badge);
          expect(html).toContain(`<h1>${tc.heading}</h1>`);
          expect(html).toContain(MSHARE_LOGO_URL);
          expect(html).toContain(MSHARE_SITE_URL);
          expect(html).toContain("Host your own private previews");
          expect(html).toContain('rel="noopener noreferrer"');
          expect(html).not.toContain("<script");
          expect(CJK_REGEX.test(html)).toBe(false);
          expect(PLACEHOLDER_REGEX.test(html)).toBe(false);
        }),
      );
    });

    it("strips all mshare branding, logo, and outbound links when hideBranding is true", async () => {
      const res = renderStatusPage("expired", true);
      expect(res.status).toBe(410);
      assertStatusHtmlSecurityHeaders(res, true);

      const html = await res.text();
      expect(html).toContain("<title>Share expired</title>");
      expect(html).toContain("<h1>Share expired</h1>");
      expect(html).not.toContain("mshare");
      expect(html).not.toContain(MSHARE_SITE_URL);
      expect(html).not.toContain(MSHARE_LOGO_URL);
      expect(html).not.toContain('rel="icon"');
      expect(html).not.toContain("<footer");
      expect(PLACEHOLDER_REGEX.test(html)).toBe(false);
    });
  });
});
