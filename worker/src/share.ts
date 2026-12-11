import type { KVStore } from "./env.ts";

/** 访问模式：token（URL 携参直达或输口令）/ password（仅口令页）/ public（显式公开） */
export type ShareMode = "token" | "password" | "public";

/** KV 中持久化的分享项元数据 */
export interface ShareRecord {
  slug: string;
  activeRev: string;
  mode: ShareMode;
  /** 对称加密后的口令（public 模式为空字符串） */
  encryptedToken: string;
  /** 过期时间戳（ISO 字符串）；null 表示永久有效 */
  expiresAt: string | null;
  enabled: boolean;
  /** 是否开启单页应用回退（未命中静态文件时回退 index.html） */
  spa: boolean;
  visits: number;
  createdAt: string;
  updatedAt: string;
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$|^[a-z0-9]$/;
const RESERVED_SLUGS = new Set(["_portal", "_admin", "healthz", "favicon.ico", "robots.txt"]);
const KV_PREFIX = "share:";

/** 校验 slug 合法性：仅允许小写字母、数字与短横线，禁止保留路径 */
export function validateSlug(slug: string): boolean {
  return SLUG_RE.test(slug) && !RESERVED_SLUGS.has(slug);
}

/** 解析有效期字符串（如 "7d"、"12h"、"30m"、"never"），返回过期 ISO 时间或 null */
export function parseTtlToExpiresAt(ttl: string, nowMs = Date.now()): string | null {
  if (ttl === "never") return null;
  const match = /^(\d+)([mhd])$/.exec(ttl);
  if (!match) {
    throw new Error(`无效的 TTL 格式: ${ttl}`);
  }
  const amount = Number(match[1]);
  if (amount <= 0) {
    throw new Error(`TTL 数值必须大于 0: ${ttl}`);
  }
  const unitMs = match[2] === "m" ? 60_000 : match[2] === "h" ? 3_600_000 : 86_400_000;
  return new Date(nowMs + amount * unitMs).toISOString();
}

/** 判断分享项是否已过期 */
export function isExpired(record: Pick<ShareRecord, "expiresAt">, nowMs = Date.now()): boolean {
  if (!record.expiresAt) return false;
  return Date.parse(record.expiresAt) <= nowMs;
}

/** 基于 Cloudflare KV 的分享项存储 */
export class ShareStore {
  constructor(private readonly kv: KVStore) {}

  async get(slug: string): Promise<ShareRecord | null> {
    const raw = await this.kv.get(`${KV_PREFIX}${slug}`);
    if (!raw) return null;
    return JSON.parse(raw) as ShareRecord;
  }

  async put(record: ShareRecord): Promise<void> {
    await this.kv.put(`${KV_PREFIX}${record.slug}`, JSON.stringify(record));
  }

  async delete(slug: string): Promise<void> {
    await this.kv.delete(`${KV_PREFIX}${slug}`);
  }

  async list(): Promise<ShareRecord[]> {
    const { keys } = await this.kv.list({ prefix: KV_PREFIX });
    const raws = await Promise.all(keys.map((k) => this.kv.get(k.name)));
    const records: ShareRecord[] = [];
    for (const raw of raws) {
      if (raw) {
        records.push(JSON.parse(raw) as ShareRecord);
      }
    }
    records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return records;
  }
}
