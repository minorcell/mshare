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

/** 对接 mshare 网关 /api/* 的 HTTP 客户端 */
export class MshareClient {
  constructor(
    private readonly cfg: CliConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  private authHeaders(extra?: Record<string, string>): Record<string, string> {
    return {
      Authorization: `Bearer ${this.cfg.adminToken}`,
      ...extra,
    };
  }

  private async requestJson<T>(path: string, init?: RequestInit): Promise<T> {
    const res = await this.fetchImpl(`${this.cfg.baseUrl}/api${path}`, {
      ...init,
      headers: this.authHeaders({
        "Content-Type": "application/json",
        ...(init?.headers as Record<string, string> | undefined),
      }),
    });
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Request failed (${res.status}): ${text}`);
    }
    return (await res.json()) as T;
  }

  async uploadFile(slug: string, rev: string, file: LocalAssetFile): Promise<void> {
    const res = await this.fetchImpl(
      `${this.cfg.baseUrl}/api/shares/${slug}/revisions/${rev}/files/${file.relativePath}`,
      {
        method: "PUT",
        headers: this.authHeaders({ "Content-Type": file.contentType }),
        body: file.content as unknown as BodyInit,
      },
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
