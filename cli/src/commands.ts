import { readFileSync } from "node:fs";
import type { ShareAdminView } from "../../worker/src/admin.ts";
import { randomHex } from "../../worker/src/crypto.ts";
import type { ShareMode } from "../../worker/src/share.ts";
import { MshareClient } from "./client.ts";
import { loadConfigWithSource, removeConfig, saveConfig } from "./config.ts";
import { collectFiles } from "./files.ts";

export interface CliRuntimeDeps {
  configPath?: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  stdout?: (line: string) => void;
  revGenerator?: () => string;
  version?: string;
}

type ShareStatus = "active" | "expired" | "disabled";

const HELP_TEXT = `用法: mshare <command> [选项]

命令:
  login --url <url> --token <token> [--skip-verify]   保存并校验网关配置
  whoami [--json]                                     查看当前登录状态与配置来源
  logout                                              删除本地网关配置
  deploy <path> --slug <name> [选项]                  发布目录或单文件 HTML
    --mode token|password|public  --public  --indexable  --no-indexable  --ttl 7d  --spa  --token <t>  --rotate-token  --json
  list [--status active|expired|disabled] [--json]    查看全部分享项
  info <slug> [--json]                                查看单个分享项完整详情与口令
  update <slug> [选项]                                更新模式、有效期、口令或重新启用
    --mode <m>  --ttl <t>  --token <t>  --rotate-token  --enable  --spa  --indexable  --no-indexable  --json
  rotate <slug> | --all [--json]                      滚动单个或全部在线受控分享口令
  revoke <slug>                                       立即下线分享项（返回 410）
  delete <slug>                                       彻底删除 KV 元数据与 R2 文件
  prune [--dry-run] [--json]                          批量清理全部已过期分享项
  --version, -v                                       显示版本号
  --help, -h                                          显示此帮助信息`;

/** 解析形如 `--key value` 与 `--flag` 的命令行参数 */
export function parseCliArgs(argv: string[]): {
  command: string;
  positionals: string[];
  flags: Record<string, string | boolean>;
} {
  const [command = "help", ...rest] = argv;
  const positionals: string[] = [];
  const flags: Record<string, string | boolean> = {};

  for (let i = 0; i < rest.length; i++) {
    const token = rest[i];
    if (token.startsWith("--")) {
      const key = token.slice(2);
      const next = rest[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = true;
      }
    } else {
      positionals.push(token);
    }
  }
  return { command, positionals, flags };
}

function getStringFlag(flags: Record<string, string | boolean>, key: string): string | undefined {
  const v = flags[key];
  return typeof v === "string" ? v : undefined;
}

function getIndexableFlag(flags: Record<string, string | boolean>): boolean | undefined {
  const enable = Boolean(flags.indexable);
  const disable = Boolean(flags["no-indexable"]);
  if (enable && disable) {
    throw new Error("Cannot combine --indexable and --no-indexable");
  }
  if (enable) return true;
  if (disable) return false;
  return undefined;
}

const DEFAULT_CONCURRENCY = 6;

async function runWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<Array<PromiseSettledResult<R>>> {
  const results = Array.from<PromiseSettledResult<R>>({ length: items.length });
  let nextIndex = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIndex < items.length) {
      const idx = nextIndex++;
      try {
        // eslint-disable-next-line no-await-in-loop -- Each worker processes queued items sequentially to bound concurrency
        results[idx] = { status: "fulfilled", value: await worker(items[idx]) };
      } catch (reason) {
        results[idx] = { status: "rejected", reason };
      }
    }
  });
  await Promise.all(workers);
  return results;
}

function getShareStatus(item: ShareAdminView): ShareStatus {
  return !item.enabled ? "disabled" : item.expired ? "expired" : "active";
}

/* v8 ignore start */
function readPackageVersion(): string {
  for (const rel of ["../../package.json", "../../../package.json"]) {
    try {
      const raw = JSON.parse(readFileSync(new URL(rel, import.meta.url), "utf-8")) as {
        version?: string;
      };
      if (raw.version) return raw.version;
    } catch {
      // try next relative path (source vs dist)
    }
  }
  return "unknown";
}
/* v8 ignore stop */

/** 执行 mshare CLI 命令主逻辑 */
export async function runCli(argv: string[], deps: CliRuntimeDeps = {}): Promise<void> {
  const out = deps.stdout ?? ((line: string) => console.log(line));
  const { command, positionals, flags } = parseCliArgs(argv);
  const asJson = Boolean(flags.json);

  if (command === "help" || command === "--help" || command === "-h") {
    out(HELP_TEXT);
    return;
  }

  if (command === "--version" || command === "-v" || command === "version") {
    out(`mshare v${deps.version ?? readPackageVersion()}`);
    return;
  }

  if (command === "logout") {
    const removed = removeConfig(deps.configPath);
    out(removed ? "已清除本地网关配置" : "未找到本地网关配置");
    return;
  }

  if (command === "login") {
    const baseUrl = getStringFlag(flags, "url") ?? positionals[0];
    const adminToken = getStringFlag(flags, "token") ?? positionals[1];
    if (!baseUrl || !adminToken) {
      throw new Error(
        "用法: mshare login --url https://<your-domain> --token <ADMIN_TOKEN> [--skip-verify]",
      );
    }
    const normalizedUrl = baseUrl.replace(/\/+$/, "");
    if (!flags["skip-verify"]) {
      const verifyClient = new MshareClient({ baseUrl: normalizedUrl, adminToken }, deps.fetchImpl);
      try {
        await verifyClient.list();
      } catch (err) {
        throw new Error(
          `网关校验失败（未覆盖本地配置，如确需离线写入请传 --skip-verify）: ${(err as Error).message}`,
          { cause: err },
        );
      }
    }
    saveConfig({ baseUrl: normalizedUrl, adminToken }, deps.configPath);
    out(`已保存网关配置: ${normalizedUrl}`);
    return;
  }

  const { config: cfg, source } = loadConfigWithSource(deps.configPath, deps.env);
  const client = new MshareClient(cfg, deps.fetchImpl);

  if (command === "whoami") {
    const items = await client.list();
    if (asJson) {
      out(
        JSON.stringify({ baseUrl: cfg.baseUrl, source, authenticated: true, shares: items.length }),
      );
      return;
    }
    out(`URL:     ${cfg.baseUrl}`);
    out(`Source:  ${source}`);
    out(`Status:  ok (${items.length} 个分享项)`);
    return;
  }

  if (command === "deploy") {
    const targetPath = positionals[0];
    const slug = getStringFlag(flags, "slug");
    if (!targetPath || !slug) {
      throw new Error(
        "用法: mshare deploy <dir-or-html> --slug <name> [--mode token|password|public] [--ttl 7d]",
      );
    }
    const mode: ShareMode | undefined = flags.public
      ? "public"
      : (getStringFlag(flags, "mode") as ShareMode | undefined);
    const indexable = getIndexableFlag(flags);
    if (indexable === true && mode !== "public") {
      throw new Error("--indexable requires --mode public (or --public)");
    }
    const files = collectFiles(targetPath);
    if (files.length === 0) {
      throw new Error(`目录下没有可上传的静态文件: ${targetPath}`);
    }
    const rev = (deps.revGenerator ?? (() => `r_${randomHex(4)}`))();
    const uploadResults = await runWithConcurrency(files, DEFAULT_CONCURRENCY, (file) =>
      client.uploadFile(slug, rev, file),
    );
    const failedUpload = uploadResults.find((r) => r.status === "rejected");
    if (failedUpload) {
      throw failedUpload.reason;
    }
    const view = await client.commit(slug, {
      rev,
      mode,
      ttl: getStringFlag(flags, "ttl"),
      spa: Boolean(flags.spa),
      indexable,
      token: getStringFlag(flags, "token"),
      rotateToken: Boolean(flags["rotate-token"]),
    });
    if (asJson) {
      out(JSON.stringify(view));
      return;
    }
    out(`发布成功 (${files.length} 个文件)`);
    out(`URL:     ${view.shareUrl}`);
    out(`Mode:    ${view.mode}`);
    if (view.indexable) {
      out(`Index:   indexable`);
    }
    if (view.mode === "password" && view.token) {
      out(`Token:   ${view.token}`);
    }
    out(`Expires: ${view.expiresAt ?? "never"}`);
    return;
  }

  if (command === "list") {
    const statusFilter = getStringFlag(flags, "status");
    if (statusFilter && !["active", "expired", "disabled"].includes(statusFilter)) {
      throw new Error(`无效状态过滤: ${statusFilter}（可选: active | expired | disabled）`);
    }
    const items = await client.list();
    const filtered = statusFilter
      ? items.filter((it) => getShareStatus(it) === statusFilter)
      : items;
    if (asJson) {
      out(JSON.stringify({ items: filtered }));
      return;
    }
    if (filtered.length === 0) {
      out("暂无分享项");
      return;
    }
    for (const it of filtered) {
      const status = getShareStatus(it);
      out(`${it.slug}\t${status}\t${it.mode}\t${it.expiresAt ?? "never"}\t${it.shareUrl}`);
    }
    return;
  }

  if (command === "info") {
    const slug = positionals[0];
    if (!slug) {
      throw new Error("用法: mshare info <slug> [--json]");
    }
    const view = await client.get(slug);
    if (asJson) {
      out(JSON.stringify(view));
      return;
    }
    out(`Slug:      ${view.slug}`);
    out(`Status:    ${getShareStatus(view)}`);
    out(`Mode:      ${view.mode}`);
    out(`URL:       ${view.shareUrl}`);
    if (view.token) {
      out(`Token:     ${view.token}`);
    }
    out(`SPA:       ${view.spa}`);
    out(`Indexable: ${view.indexable}`);
    out(`Visits:    ${view.visits}`);
    out(`Revision:  ${view.activeRev}`);
    out(`Expires:   ${view.expiresAt ?? "never"}`);
    out(`Created:   ${view.createdAt}`);
    out(`Updated:   ${view.updatedAt}`);
    return;
  }

  if (command === "rotate") {
    const slug = positionals[0];
    const rotateAll = Boolean(flags.all);
    if (!slug && !rotateAll) {
      throw new Error("用法: mshare rotate <slug> | --all [--json]");
    }
    if (!rotateAll) {
      const view = await client.update(slug, { rotateToken: true });
      if (asJson) {
        out(JSON.stringify(view));
        return;
      }
      out(`已轮换 ${view.slug}: ${view.shareUrl}`);
      if (view.mode === "password" && view.token) {
        out(`Token: ${view.token}`);
      }
      return;
    }
    const items = await client.list();
    const targets = items.filter((it) => it.enabled && !it.expired && it.mode !== "public");
    if (targets.length === 0) {
      if (asJson) {
        out(JSON.stringify({ rotated: [], failed: [] }));
      } else {
        out("没有可轮换口令的在线受控分享项");
      }
      return;
    }
    const settled = await runWithConcurrency(targets, DEFAULT_CONCURRENCY, (item) =>
      client.update(item.slug, { rotateToken: true }),
    );
    const rotated: ShareAdminView[] = [];
    const failed: Array<{ slug: string; error: string }> = [];
    for (const [idx, result] of settled.entries()) {
      if (result.status === "fulfilled") {
        rotated.push(result.value);
      } else {
        failed.push({ slug: targets[idx].slug, error: (result.reason as Error).message });
      }
    }
    if (asJson) {
      out(JSON.stringify({ rotated, failed }));
    } else {
      for (const view of rotated) {
        const suffix = view.mode === "password" && view.token ? ` (token: ${view.token})` : "";
        out(`已轮换 ${view.slug}: ${view.shareUrl}${suffix}`);
      }
    }
    if (failed.length > 0) {
      const summary = failed.map((f) => `${f.slug} (${f.error})`).join(", ");
      throw new Error(`部分分享项轮换失败: ${summary}`);
    }
    return;
  }

  if (command === "update") {
    const slug = positionals[0];
    if (!slug) {
      throw new Error(
        "用法: mshare update <slug> [--ttl 14d] [--mode token|password|public] [--rotate-token]",
      );
    }
    const indexable = getIndexableFlag(flags);
    const view = await client.update(slug, {
      mode: getStringFlag(flags, "mode") as ShareMode | undefined,
      ttl: getStringFlag(flags, "ttl"),
      rotateToken: Boolean(flags["rotate-token"]),
      token: getStringFlag(flags, "token"),
      enabled: flags.enable ? true : undefined,
      spa: flags.spa ? true : undefined,
      indexable,
    });
    if (asJson) {
      out(JSON.stringify(view));
      return;
    }
    out(`已更新 ${view.slug}: ${view.shareUrl} (expires: ${view.expiresAt ?? "never"})`);
    if (view.mode === "password" && view.token) {
      out(`Token: ${view.token}`);
    }
    return;
  }

  if (command === "revoke") {
    const slug = positionals[0];
    if (!slug) throw new Error("用法: mshare revoke <slug>");
    await client.revoke(slug);
    out(`已下线 ${slug}`);
    return;
  }

  if (command === "delete") {
    const slug = positionals[0];
    if (!slug) throw new Error("用法: mshare delete <slug>");
    const res = await client.delete(slug);
    out(`已删除 ${res.slug}（清理 ${res.deletedFiles} 个静态文件）`);
    return;
  }

  if (command === "prune") {
    const dryRun = Boolean(flags["dry-run"]);
    const items = await client.list();
    const expiredItems = items.filter((it) => it.expired);
    if (expiredItems.length === 0) {
      if (asJson) {
        out(JSON.stringify({ dryRun, deleted: [], totalFiles: 0, failed: [] }));
      } else {
        out("没有已过期的分享项");
      }
      return;
    }
    if (dryRun) {
      const slugs = expiredItems.map((it) => it.slug);
      if (asJson) {
        out(JSON.stringify({ dryRun: true, candidates: slugs }));
      } else {
        out(`待清理 ${slugs.length} 个已过期分享项: ${slugs.join(", ")}`);
      }
      return;
    }
    const settled = await runWithConcurrency(expiredItems, DEFAULT_CONCURRENCY, (item) =>
      client.delete(item.slug),
    );
    const deleted: Array<{ slug: string; deletedFiles: number }> = [];
    const failed: Array<{ slug: string; error: string }> = [];
    let totalFiles = 0;
    for (const [idx, result] of settled.entries()) {
      if (result.status === "fulfilled") {
        deleted.push({ slug: result.value.slug, deletedFiles: result.value.deletedFiles });
        totalFiles += result.value.deletedFiles;
      } else {
        failed.push({ slug: expiredItems[idx].slug, error: (result.reason as Error).message });
      }
    }
    if (asJson) {
      out(JSON.stringify({ dryRun: false, deleted, totalFiles, failed }));
    } else if (deleted.length > 0) {
      out(`已清理 ${deleted.length} 个已过期分享项（共删除 ${totalFiles} 个静态文件）`);
    }
    if (failed.length > 0) {
      const summary = failed.map((f) => `${f.slug} (${f.error})`).join(", ");
      throw new Error(`部分过期分享项清理失败: ${summary}`);
    }
    return;
  }

  throw new Error(`未知命令: ${command}（运行 mshare --help 查看用法）`);
}
