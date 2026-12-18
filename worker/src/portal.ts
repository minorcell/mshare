import {
  applySecurityHeaders,
  MSHARE_FAVICON_TAG,
  MSHARE_LOGO_URL,
  MSHARE_REPO_URL,
  MSHARE_SITE_URL,
} from "./status.ts";
import gatewayHtml from "./ui/gateway.html";
import portalApiJs from "./ui/portal/api.portal.js";
import portalAppJs from "./ui/portal/app.portal.js";
import portalHtml from "./ui/portal/index.html";
import portalStylesCss from "./ui/portal/styles.css";

const PORTAL_ASSETS: Record<string, { body: string; contentType: string }> = {
  "/_portal/styles.css": {
    body: portalStylesCss,
    contentType: "text/css; charset=utf-8",
  },
  "/_portal/api.js": {
    body: portalApiJs,
    contentType: "application/javascript; charset=utf-8",
  },
  "/_portal/app.js": {
    body: portalAppJs,
    contentType: "application/javascript; charset=utf-8",
  },
};

/**
 * Render the standalone Admin Portal (/) backed by HttpOnly session cookies.
 */
export function renderPortalPage(): Response {
  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "X-Frame-Options": "DENY",
  });
  applySecurityHeaders(headers, false);
  return new Response(portalHtml, { status: 200, headers });
}

/**
 * Serve split static Admin Portal assets (/_portal/styles.css, /_portal/api.js, /_portal/app.js).
 * Returns null for unrecognized paths so the router can return a standard 404.
 */
export function servePortalAsset(pathname: string): Response | null {
  const asset = PORTAL_ASSETS[pathname];
  if (!asset) {
    return null;
  }
  const headers = new Headers({
    "Content-Type": asset.contentType,
    "X-Frame-Options": "DENY",
  });
  applySecurityHeaders(headers, false);
  return new Response(asset.body, { status: 200, headers });
}

/**
 * Render the minimal Nginx-style gateway landing page for share host root (/)
 * when Admin Portal is isolated onto a separate ADMIN_HOST.
 */
export function renderGatewayPage(hideBranding = false): Response {
  const pageTitle = hideBranding ? "Static Sharing Gateway" : "mshare gateway";
  const faviconTag = hideBranding ? "" : MSHARE_FAVICON_TAG;
  const brandBlock = hideBranding
    ? '<div class="brand"><h1>Static Sharing Gateway</h1></div>'
    : `<div class="brand"><img src="${MSHARE_LOGO_URL}" alt="mshare" /><h1>mshare gateway</h1></div>`;
  const footerBlock = hideBranding
    ? ""
    : `<hr /><footer>Powered by <a href="${MSHARE_SITE_URL}" target="_blank" rel="noopener noreferrer">mshare</a> · <a href="${MSHARE_REPO_URL}" target="_blank" rel="noopener noreferrer">GitHub</a></footer>`;

  const replacements: Record<string, string> = {
    PAGE_TITLE: pageTitle,
    FAVICON_TAG: faviconTag,
    BRAND_BLOCK: brandBlock,
    FOOTER_BLOCK: footerBlock,
  };
  const html = gatewayHtml.replace(
    /\{\{(PAGE_TITLE|FAVICON_TAG|BRAND_BLOCK|FOOTER_BLOCK)\}\}/g,
    (_, key: string) => replacements[key],
  );

  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "X-Frame-Options": "DENY",
  });
  applySecurityHeaders(headers, false);
  return new Response(html, { status: 200, headers });
}
