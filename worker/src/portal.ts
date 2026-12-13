import { applySecurityHeaders } from "./gate.ts";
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
