import { applySecurityHeaders } from "./gate.ts";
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
export function renderGatewayPage(): Response {
  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "X-Frame-Options": "DENY",
  });
  applySecurityHeaders(headers, false);
  return new Response(gatewayHtml, { status: 200, headers });
}
