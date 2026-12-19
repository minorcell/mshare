import type { ShareAdminView } from "../../worker/src/admin.ts";
import type { ShareMode } from "../../worker/src/share.ts";
import type { CliConfig } from "./config.ts";
import type { LocalAssetFile } from "./files.ts";

export interface CommitOptions {
  rev: string;
  description?: string;
  mode?: ShareMode;
  ttl?: string;
  spa?: boolean;
  indexable?: boolean;
  token?: string;
  rotateToken?: boolean;
}

export interface UpdateOptions {
  description?: string;
  mode?: ShareMode;
  ttl?: string;
  enabled?: boolean;
  spa?: boolean;
  indexable?: boolean;
  rotateToken?: boolean;
  token?: string;
}

export interface MshareClientOptions {
  /** Max retries for 429 / transient 502-504 responses (default 5) */
  maxRetries?: number;
  /** Initial exponential backoff delay in ms when Retry-After is absent (default 1000) */
  baseRetryDelayMs?: number;
  /** Maximum delay in ms between retries (default 60000) */
  maxRetryDelayMs?: number;
  /** Injectable sleep function for deterministic tests */
  sleep?: (ms: number) => Promise<void>;
  /** Injectable clock function for deterministic tests */
  now?: () => number;
}

const DEFAULT_MAX_RETRIES = 5;
const DEFAULT_BASE_RETRY_DELAY_MS = 1_000;
const DEFAULT_MAX_RETRY_DELAY_MS = 60_000;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function parseRetryAfterMs(header: string | null, nowMs: number): number | null {
  if (!header) return null;
  const trimmed = header.trim();
  if (/^\d+$/.test(trimmed)) {
    return Number(trimmed) * 1_000;
  }
  if (!trimmed.includes(" ")) {
    return null;
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    return Math.max(0, parsedDate - nowMs);
  }
  return null;
}

function isRetryableStatus(status: number, allowServerRetry: boolean): boolean {
  return (
    status === 429 || (allowServerRetry && (status === 502 || status === 503 || status === 504))
  );
}

/** 对接 mshare 网关 /api/* 的 HTTP 客户端 */
export class MshareClient {
  private readonly maxRetries: number;
  private readonly baseRetryDelayMs: number;
  private readonly maxRetryDelayMs: number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;
  /** Shared cooldown timestamp so concurrent workers pause together after HTTP 429 */
  private rateLimitUntilMs = 0;

  constructor(
    private readonly cfg: CliConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    options: MshareClientOptions = {},
  ) {
    this.maxRetries = options.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.baseRetryDelayMs = options.baseRetryDelayMs ?? DEFAULT_BASE_RETRY_DELAY_MS;
    this.maxRetryDelayMs = options.maxRetryDelayMs ?? DEFAULT_MAX_RETRY_DELAY_MS;
    this.sleep = options.sleep ?? defaultSleep;
    this.now = options.now ?? Date.now;
  }

  private authHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      Authorization: `Bearer ${this.cfg.adminToken}`,
      ...extra,
    };
  }

  private async fetchWithRetry(
    url: string,
    init: RequestInit,
    allowServerRetry: boolean,
    attempt = 0,
  ): Promise<Response> {
    const waitMs = this.rateLimitUntilMs - this.now();
    if (waitMs > 0) {
      await this.sleep(waitMs);
    }
    const res = await this.fetchImpl(url, init);
    if (res.ok || attempt >= this.maxRetries || !isRetryableStatus(res.status, allowServerRetry)) {
      return res;
    }
    const nowMs = this.now();
    const retryAfterMs = parseRetryAfterMs(res.headers.get("Retry-After"), nowMs);
    const fallbackMs = this.baseRetryDelayMs * 2 ** attempt;
    const delayMs = Math.min(this.maxRetryDelayMs, Math.max(0, retryAfterMs ?? fallbackMs));
    if (res.status === 429) {
      this.rateLimitUntilMs = Math.max(this.rateLimitUntilMs, nowMs + delayMs);
    }
    await res.text();
    await this.sleep(delayMs);
    return this.fetchWithRetry(url, init, allowServerRetry, attempt + 1);
  }

  private async requestJson<T>(path: string, init?: RequestInit): Promise<T> {
    const method = (init?.method ?? "GET").toUpperCase();
    const res = await this.fetchWithRetry(
      `${this.cfg.baseUrl}/api${path}`,
      {
        ...init,
        headers: this.authHeaders({
          "Content-Type": "application/json",
          ...(init?.headers as Record<string, string> | undefined),
        }),
      },
      method === "GET",
    );
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Request failed (${res.status}): ${text}`);
    }
    return (await res.json()) as T;
  }

  async uploadFile(slug: string, rev: string, file: LocalAssetFile): Promise<void> {
    const res = await this.fetchWithRetry(
      `${this.cfg.baseUrl}/api/shares/${slug}/revisions/${rev}/files/${file.relativePath}`,
      {
        method: "PUT",
        headers: this.authHeaders({ "Content-Type": file.contentType }),
        body: file.content as unknown as BodyInit,
      },
      true,
    );
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Failed to upload ${file.relativePath} (${res.status}): ${text}`);
    }
  }

  commit(slug: string, opts: CommitOptions): Promise<ShareAdminView> {
    return this.requestJson<ShareAdminView>(`/shares/${slug}/commit`, {
      method: "POST",
      body: JSON.stringify(opts),
    });
  }

  async listWithMeta(): Promise<{
    items: ShareAdminView[];
    workerVersion?: string;
    updateCheckDisabled?: boolean;
  }> {
    return this.requestJson<{
      items: ShareAdminView[];
      workerVersion?: string;
      updateCheckDisabled?: boolean;
    }>("/shares");
  }

  async list(): Promise<ShareAdminView[]> {
    const data = await this.listWithMeta();
    return data.items;
  }

  get(slug: string): Promise<ShareAdminView> {
    return this.requestJson<ShareAdminView>(`/shares/${slug}`);
  }

  update(slug: string, opts: UpdateOptions): Promise<ShareAdminView> {
    return this.requestJson<ShareAdminView>(`/shares/${slug}`, {
      method: "PATCH",
      body: JSON.stringify(opts),
    });
  }

  revoke(slug: string): Promise<ShareAdminView> {
    return this.requestJson<ShareAdminView>(`/shares/${slug}/revoke`, {
      method: "POST",
    });
  }

  delete(slug: string): Promise<{ ok: boolean; slug: string; deletedFiles: number }> {
    return this.requestJson<{ ok: boolean; slug: string; deletedFiles: number }>(
      `/shares/${slug}`,
      { method: "DELETE" },
    );
  }
}
