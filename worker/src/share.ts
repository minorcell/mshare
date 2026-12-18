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
  /** Optional admin-only short note describing this share (never exposed to visitors) */
  description?: string;
  /** Whether SPA fallback is enabled (serves index.html when static asset is missing) */
  spa: boolean;
  /** Whether search engines may index this public share (default false) */
  indexable?: boolean;
  visits: number;
  createdAt: string;
  updatedAt: string;
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$|^[a-z0-9]$/;
const RESERVED_SLUGS = new Set(["api", "healthz", "favicon.ico", "robots.txt", "llms.txt"]);
const KV_PREFIX = "share:";
const VISITS_PREFIX = "visits:";

function parseVisits(raw: string | null, fallback: number): number {
  if (raw === null || !/^\d+$/.test(raw)) return fallback;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) ? parsed : fallback;
}

export const MAX_DESCRIPTION_LENGTH = 200;

/**
 * Validate and normalize an optional admin-only share description:
 * collapses newlines/tabs into single spaces, trims ends, and enforces max length.
 */
export function normalizeDescription(input: unknown): string {
  if (typeof input !== "string") {
    throw new Error("Description must be a string.");
  }
  const normalized = input.replace(/[\r\n\t]+/g, " ").trim();
  if (normalized.length > MAX_DESCRIPTION_LENGTH) {
    throw new Error(`Description must be at most ${MAX_DESCRIPTION_LENGTH} characters.`);
  }
  return normalized;
}

/** 校验 slug 合法性：仅允许小写字母、数字与短横线，禁止保留路径 */
export function validateSlug(slug: string): boolean {
  return SLUG_RE.test(slug) && !RESERVED_SLUGS.has(slug);
}

/** 解析有效期字符串（如 "7d"、"12h"、"30m"、"never"），返回过期 ISO 时间或 null */
export function parseTtlToExpiresAt(ttl: string, nowMs = Date.now()): string | null {
  if (ttl === "never") return null;
  const match = /^(\d+)([mhd])$/.exec(ttl);
  if (!match) {
    throw new Error(`Invalid TTL format: ${ttl}`);
  }
  const amount = Number(match[1]);
  if (amount <= 0) {
    throw new Error(`TTL value must be greater than 0: ${ttl}`);
  }
  const unitMs = match[2] === "m" ? 60_000 : match[2] === "h" ? 3_600_000 : 86_400_000;
  return new Date(nowMs + amount * unitMs).toISOString();
}

/** Check whether a share is explicitly opted in to search engine indexing */
export function isIndexableShare(record: Pick<ShareRecord, "mode" | "indexable">): boolean {
  return record.mode === "public" && record.indexable === true;
}

/** 判断分享项是否已过期 */
export function isExpired(record: Pick<ShareRecord, "expiresAt">, nowMs = Date.now()): boolean {
  if (!record.expiresAt) return false;
  return Date.parse(record.expiresAt) <= nowMs;
}

function isShareRecord(value: unknown): value is ShareRecord {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as ShareRecord).slug === "string" &&
    typeof (value as ShareRecord).activeRev === "string" &&
    typeof (value as ShareRecord).updatedAt === "string"
  );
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
    await this.kv.put(`${KV_PREFIX}${record.slug}`, JSON.stringify(record), { metadata: record });
  }

  async delete(slug: string): Promise<void> {
    await Promise.all([
      this.kv.delete(`${KV_PREFIX}${slug}`),
      this.kv.delete(`${VISITS_PREFIX}${slug}`),
    ]);
  }

  /** 读取独立存储的访问计数；若尚未迁移则回退到旧记录中的 visits */
  async getVisits(slug: string, fallback = 0): Promise<number> {
    const raw = await this.kv.get(`${VISITS_PREFIX}${slug}`);
    return parseVisits(raw, fallback);
  }

  /** 在独立 KV key 上递增访问次数，避免读路径覆写主 ShareRecord */
  async incrementVisits(slug: string, fallback = 0): Promise<number> {
    const next = (await this.getVisits(slug, fallback)) + 1;
    await this.kv.put(`${VISITS_PREFIX}${slug}`, String(next));
    return next;
  }

  async list(): Promise<ShareRecord[]> {
    const records: ShareRecord[] = [];
    const fallbackKeys: string[] = [];
    let cursor: string | undefined;

    for (;;) {
      // eslint-disable-next-line no-await-in-loop -- KV cursor pagination is inherently sequential
      const page = await this.kv.list(
        cursor ? { prefix: KV_PREFIX, cursor } : { prefix: KV_PREFIX },
      );
      for (const entry of page.keys) {
        if (isShareRecord(entry.metadata)) {
          records.push(entry.metadata);
        } else {
          fallbackKeys.push(entry.name);
        }
      }
      if (page.list_complete !== false || !page.cursor) {
        break;
      }
      cursor = page.cursor;
    }

    if (fallbackKeys.length > 0) {
      const raws = await Promise.all(fallbackKeys.map((name) => this.kv.get(name)));
      for (const raw of raws) {
        if (raw) {
          records.push(JSON.parse(raw) as ShareRecord);
        }
      }
    }

    records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return records;
  }
}
