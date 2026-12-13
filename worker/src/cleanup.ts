import { deleteR2Prefix } from "./assets.ts";
import type { Env } from "./env.ts";
import { ShareStore } from "./share.ts";

/** 默认过期后宽限期：7 天（宽限期内仍允许管理员续期恢复，超过后物理清理 R2 与 KV） */
export const DEFAULT_EXPIRED_GRACE_MS = 7 * 86_400_000;

/** 默认孤儿/历史版本保护窗口：24 小时（避免误删正在上传中的新版本文件） */
export const DEFAULT_ORPHAN_GRACE_MS = 24 * 3_600_000;

export interface CleanupOptions {
  nowMs?: number;
  expiredGraceMs?: number;
  orphanGraceMs?: number;
}

export interface CleanupSummary {
  deletedExpiredShares: number;
  deletedExpiredObjects: number;
  deletedOrphanObjects: number;
}

function parseReleaseKey(key: string): { slug: string; rev: string } | null {
  if (!key.startsWith("releases/")) return null;
  const rest = key.slice("releases/".length);
  const firstSlash = rest.indexOf("/");
  if (firstSlash <= 0) return null;
  const slug = rest.slice(0, firstSlash);
  const afterSlug = rest.slice(firstSlash + 1);
  const secondSlash = afterSlug.indexOf("/");
  if (secondSlash <= 0) return null;
  const rev = afterSlug.slice(0, secondSlash);
  return { slug, rev };
}

/**
 * 清理 R2 中超过宽限期的过期分享、覆盖发布后的历史旧版本及中断上传遗留的孤儿对象。
 */
export async function sweepStaleAssets(
  env: Env,
  options: CleanupOptions = {},
): Promise<CleanupSummary> {
  const nowMs = options.nowMs ?? Date.now();
  const expiredGraceMs = options.expiredGraceMs ?? DEFAULT_EXPIRED_GRACE_MS;
  const orphanGraceMs = options.orphanGraceMs ?? DEFAULT_ORPHAN_GRACE_MS;

  const store = new ShareStore(env.SHARES_KV);
  const records = await store.list();
  const activeRevs = new Map<string, string>();

  let deletedExpiredShares = 0;
  let deletedExpiredObjects = 0;

  for (const record of records) {
    if (record.expiresAt && Date.parse(record.expiresAt) + expiredGraceMs <= nowMs) {
      // eslint-disable-next-line no-await-in-loop -- 顺序清理单个过期分享，避免瞬时并发打满 R2/KV 配额
      deletedExpiredObjects += await deleteR2Prefix(env.ASSETS_R2, `releases/${record.slug}/`);
      // eslint-disable-next-line no-await-in-loop -- 待 R2 前缀清理后再删除 KV 元数据
      await store.delete(record.slug);
      deletedExpiredShares += 1;
    } else {
      activeRevs.set(record.slug, record.activeRev);
    }
  }

  let deletedOrphanObjects = 0;
  let cursor: string | undefined;

  for (;;) {
    // eslint-disable-next-line no-await-in-loop -- R2 list 必须按游标顺序分页拉取
    const page = await env.ASSETS_R2.list({ prefix: "releases/", cursor });
    const toDelete: string[] = [];

    for (const obj of page.objects) {
      const parsed = parseReleaseKey(obj.key);
      if (!parsed) continue;
      if (activeRevs.get(parsed.slug) === parsed.rev) continue;
      if (obj.uploaded && nowMs - obj.uploaded.getTime() < orphanGraceMs) continue;
      toDelete.push(obj.key);
    }

    if (toDelete.length > 0) {
      // eslint-disable-next-line no-await-in-loop -- 按分页批量删除孤儿对象
      await env.ASSETS_R2.delete(toDelete);
      deletedOrphanObjects += toDelete.length;
    }

    if (!page.truncated) break;
    cursor = page.cursor;
  }

  return {
    deletedExpiredShares,
    deletedExpiredObjects,
    deletedOrphanObjects,
  };
}
