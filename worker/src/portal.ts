import { applySecurityHeaders } from "./gate.ts";
import gatewayHtml from "./ui/gateway.html";
import portalHtml from "./ui/portal.html";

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
