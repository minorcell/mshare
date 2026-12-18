import type { Env } from "./env.ts";
import statusHtmlTemplate from "./ui/status.html";

export const MSHARE_SITE_URL = "https://share.minorcell.dev/mshare/";
export const MSHARE_REPO_URL = "https://github.com/minorcell/mshare";
export const MSHARE_LOGO_URL =
  "https://raw.githubusercontent.com/minorcell/mshare/main/assets/logo.png";

export const MSHARE_FAVICON_TAG = `<link rel="icon" href="${MSHARE_LOGO_URL}" />`;

/** Apply unified security, referrer, robots, and cache headers */
export function applySecurityHeaders(
  headers: Headers,
  isPublic: boolean,
  isIndexable = false,
): void {
  if (isIndexable) {
    headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  } else {
    headers.set("X-Robots-Tag", "noindex, nofollow");
    headers.set("Referrer-Policy", "no-referrer");
  }
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  if (!isPublic) {
    headers.set("Cache-Control", "private, no-store");
  }
}

export type VisitorStatusKind = "expired" | "revoked" | "not_found";

interface StatusSpec {
  status: number;
  pageTitle: string;
  badge: string;
  heading: string;
  message: string;
  clearSiteData: boolean;
  iconSvg: string;
}

const STATUS_SPECS: Record<VisitorStatusKind, StatusSpec> = {
  expired: {
    status: 410,
    pageTitle: "Share expired",
    badge: "410 · EXPIRED",
    heading: "Share expired",
    message: "This temporary preview has expired and is no longer available.",
    clearSiteData: true,
    iconSvg:
      '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><polyline points="12 7 12 12 15 14"/></svg>',
  },
  revoked: {
    status: 410,
    pageTitle: "Share unavailable",
    badge: "410 · REVOKED",
    heading: "Share unavailable",
    message: "This share has been revoked by its owner.",
    clearSiteData: true,
    iconSvg:
      '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="10" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/><line x1="2" y1="2" x2="22" y2="22"/></svg>',
  },
  not_found: {
    status: 404,
    pageTitle: "Share not found",
    badge: "404 · NOT FOUND",
    heading: "Share not found",
    message:
      "This link does not point to an active share. Check the URL or ask the sender for a new link.",
    clearSiteData: false,
    iconSvg:
      '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/><line x1="2" y1="2" x2="22" y2="22"/></svg>',
  },
};

/**
 * Determine whether mshare branding and outbound attribution links should be hidden
 * on visitor-facing pages (gate, 410/404 status pages, and gateway root).
 */
export function isBrandingHidden(env?: Pick<Env, "HIDE_BRANDING">): boolean {
  const raw = env?.HIDE_BRANDING?.trim().toLowerCase();
  return raw === "true" || raw === "1";
}

/**
 * Return true when a request comes from a browser document navigation that accepts HTML.
 * Non-HTML clients (curl, API scripts, subresource fetches) stay on lightweight plain-text responses.
 */
export function prefersHtml(request: Request): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return false;
  }
  const accept = request.headers.get("Accept") ?? "";
  if (!accept.toLowerCase().includes("text/html")) {
    return false;
  }
  const fetchDest = request.headers.get("Sec-Fetch-Dest");
  if (fetchDest && fetchDest.toLowerCase() !== "document") {
    return false;
  }
  return true;
}

/**
 * Render a standalone, zero-dependency HTML status page for expired (410),
 * revoked (410), or missing (404) shares. Never reflects untrusted slug text.
 */
export function renderStatusPage(kind: VisitorStatusKind, hideBranding = false): Response {
  const spec = STATUS_SPECS[kind];
  const pageTitle = hideBranding ? spec.pageTitle : `${spec.pageTitle} — mshare`;
  const faviconTag = hideBranding ? "" : MSHARE_FAVICON_TAG;
  const footerBlock = hideBranding
    ? ""
    : `<footer class="attribution">Powered by <a href="${MSHARE_SITE_URL}" target="_blank" rel="noopener noreferrer">mshare</a> · <a href="${MSHARE_SITE_URL}" target="_blank" rel="noopener noreferrer">Host your own private previews &rarr;</a></footer>`;

  const replacements: Record<string, string> = {
    PAGE_TITLE: pageTitle,
    FAVICON_TAG: faviconTag,
    ICON_SVG: spec.iconSvg,
    STATUS_BADGE: spec.badge,
    HEADING: spec.heading,
    MESSAGE: spec.message,
    FOOTER_BLOCK: footerBlock,
  };

  const html = statusHtmlTemplate.replace(
    /\{\{(PAGE_TITLE|FAVICON_TAG|ICON_SVG|STATUS_BADGE|HEADING|MESSAGE|FOOTER_BLOCK)\}\}/g,
    (_, key: string) => replacements[key],
  );

  const headers = new Headers({
    "Content-Type": "text/html; charset=utf-8",
    "X-Frame-Options": "DENY",
  });
  if (spec.clearSiteData) {
    headers.set("Clear-Site-Data", '"cache", "storage"');
  }
  applySecurityHeaders(headers, false);
  return new Response(html, { status: spec.status, headers });
}
