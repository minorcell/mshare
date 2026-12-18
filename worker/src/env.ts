/**
 * Cloudflare Worker 运行时最小绑定契约，便于单测注入内存实现。
 */

export interface KVStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { metadata?: unknown }): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string; cursor?: string }): Promise<{
    keys: Array<{ name: string; metadata?: unknown }>;
    list_complete?: boolean;
    cursor?: string;
  }>;
}

export interface R2ObjectLike {
  body?: ReadableStream<Uint8Array> | Uint8Array | string | null;
  size?: number;
  httpEtag?: string;
  range?: { offset?: number; length?: number };
  httpMetadata?: { contentType?: string };
}

export interface R2BucketLike {
  get(key: string, options?: { onlyIf?: Headers; range?: Headers }): Promise<R2ObjectLike | null>;
  put(
    key: string,
    value: ArrayBuffer | Uint8Array | string | ReadableStream<Uint8Array>,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
  list(options?: { prefix?: string; cursor?: string }): Promise<{
    objects: Array<{ key: string; uploaded?: Date }>;
    truncated: boolean;
    cursor?: string;
  }>;
}

export interface WaitUntilContext {
  waitUntil(promise: Promise<unknown>): void;
}

export interface RateLimiter {
  limit(options: { key: string }): Promise<{ success: boolean }>;
}

export interface Env {
  SHARES_KV: KVStore;
  ASSETS_R2: R2BucketLike;
  /** 管理员鉴权口令（同时用于 CLI 与 Portal 登录） */
  ADMIN_TOKEN: string;
  /** 对称加密密钥，用于加密存储在 KV 中的分享口令（支持 Portal 一键复制） */
  ADMIN_SECRET: string;
  /** 可选：口令解锁与错误 token 探测限流 */
  UNLOCK_RATE_LIMITER?: RateLimiter;
  /** 可选：管理接口鉴权失败限流 */
  API_AUTH_RATE_LIMITER?: RateLimiter;
  /** 可选：未知 slug 404 扫描限流 */
  MISS_RATE_LIMITER?: RateLimiter;
  /** 可选：Cloudflare Turnstile 公钥（与 TURNSTILE_SECRET_KEY 同时配置生效） */
  TURNSTILE_SITE_KEY?: string;
  /** 可选：Cloudflare Turnstile 密钥（通过 wrangler secret put 写入） */
  TURNSTILE_SECRET_KEY?: string;
  /** Optional dedicated hostname for Admin Portal (/) and Admin API (/api/*) origin isolation */
  ADMIN_HOST?: string;
  /** Optional public share origin (e.g. https://share.example.com) used to build shareUrl when serving Admin API on ADMIN_HOST */
  SHARE_ORIGIN?: string;
  /** Optional: set to "true" or "1" to hide mshare branding and outbound links on visitor-facing pages */
  HIDE_BRANDING?: string;
  /** Optional: set to "true" or "1" to disable Admin Portal client-side update checks */
  DISABLE_UPDATE_CHECK?: string;
}
