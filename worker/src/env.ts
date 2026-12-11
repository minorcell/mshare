/**
 * Cloudflare Worker 运行时最小绑定契约，便于单测注入内存实现。
 */

export interface KVStore {
  get(key: string): Promise<string | null>;
  put(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  list(options?: { prefix?: string }): Promise<{ keys: Array<{ name: string }> }>;
}

export interface R2ObjectLike {
  body: ReadableStream<Uint8Array> | Uint8Array | string | null;
  httpMetadata?: { contentType?: string };
}

export interface R2BucketLike {
  get(key: string): Promise<R2ObjectLike | null>;
  put(
    key: string,
    value: ArrayBuffer | Uint8Array | string | ReadableStream<Uint8Array>,
    options?: { httpMetadata?: { contentType?: string } },
  ): Promise<unknown>;
  delete(keys: string | string[]): Promise<void>;
  list(options?: { prefix?: string; cursor?: string }): Promise<{
    objects: Array<{ key: string }>;
    truncated: boolean;
    cursor?: string;
  }>;
}

export interface Env {
  SHARES_KV: KVStore;
  ASSETS_R2: R2BucketLike;
  /** 管理员鉴权口令（同时用于 CLI 与 Portal 登录） */
  ADMIN_TOKEN: string;
  /** 对称加密密钥，用于加密存储在 KV 中的分享口令（支持 Portal 一键复制） */
  ADMIN_SECRET: string;
}
