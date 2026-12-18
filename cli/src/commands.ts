import { readFileSync } from "node:fs";
import type { ShareAdminView } from "../../worker/src/admin.ts";
import { randomHex } from "../../worker/src/crypto.ts";
import type { ShareMode } from "../../worker/src/share.ts";
import { MshareClient } from "./client.ts";
import { loadConfigWithSource, removeConfig, saveConfig } from "./config.ts";
import { collectFiles } from "./files.ts";
import { checkForUpdates, defaultUpdateCachePath, formatUpdateHints } from "./update-check.ts";

export interface CliRuntimeDeps {
  configPath?: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  revGenerator?: () => string;
  version?: string;
  nowMs?: number;
}

type ShareStatus = "active" | "expired" | "disabled";

const HELP_TEXT = `Usage: mshare <command> [options]

Commands:
  login --url <url> --token <token> [--skip-verify]   Save and verify gateway config
  whoami [--json]                                     Show active gateway and auth status
  logout                                              Remove local gateway config
  deploy <path> --slug <name> [options]               Publish a directory or single HTML file
    --description <text> (--desc)  --mode token|password|public  --public  --indexable  --no-indexable  --ttl 7d  --spa  --token <t>  --rotate-token  --json
  list [--status active|expired|disabled] [--json]    List all shares
  info <slug> [--json]                                Inspect a share's details and token
  update <slug> [options]                             Update description, mode, TTL, token, or re-enable
    --description <text> (--desc)  --mode <m>  --ttl <t>  --token <t>  --rotate-token  --enable  --spa  --indexable  --no-indexable  --json
  rotate <slug> | --all [--json]                      Rotate token for one or all active shares
  revoke <slug>                                       Revoke a share immediately (returns 410)
  delete <slug>                                       Delete KV metadata and R2 files permanently
  prune [--dry-run] [--json]                          Delete all expired shares in bulk
  --version, -v                                       Show CLI version
  --help, -h                                          Show this help message`;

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

function getDescriptionFlag(flags: Record<string, string | boolean>): string | undefined {
  const full = getStringFlag(flags, "description");
  const short = getStringFlag(flags, "desc");
  if (full !== undefined && short !== undefined) {
    throw new Error("Cannot combine --description and --desc");
  }
  return full ?? short;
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
  const errOut = deps.stderr ?? ((line: string) => console.error(line));
  const currentCliVersion = deps.version ?? readPackageVersion();
  const { command, positionals, flags } = parseCliArgs(argv);
  const asJson = Boolean(flags.json);

  async function maybeEmitUpdateHints(workerVersion?: string): Promise<void> {
    const result = await checkForUpdates({
      currentCliVersion,
      workerVersion,
      cachePath: defaultUpdateCachePath(deps.configPath),
      env: deps.env,
      fetchImpl: deps.fetchImpl,
      nowMs: deps.nowMs,
    });
    for (const hint of formatUpdateHints(result, currentCliVersion, workerVersion)) {
      errOut(hint);
    }
  }

  if (command === "help" || command === "--help" || command === "-h") {
    out(HELP_TEXT);
    return;
  }

  if (command === "--version" || command === "-v" || command === "version") {
    out(`mshare v${currentCliVersion}`);
    return;
  }

  if (command === "logout") {
    const removed = removeConfig(deps.configPath);
    out(removed ? "Removed local gateway config." : "No local gateway config found.");
    return;
  }

  if (command === "login") {
    const baseUrl = getStringFlag(flags, "url") ?? positionals[0];
    const adminToken = getStringFlag(flags, "token") ?? positionals[1];
    if (!baseUrl || !adminToken) {
      throw new Error(
        "Usage: mshare login --url https://<your-domain> --token <ADMIN_TOKEN> [--skip-verify]",
      );
    }
    const normalizedUrl = baseUrl.replace(/\/+$/, "");
    if (!flags["skip-verify"]) {
      const verifyClient = new MshareClient({ baseUrl: normalizedUrl, adminToken }, deps.fetchImpl);
      try {
        await verifyClient.list();
      } catch (err) {
        throw new Error(
          `Gateway verification failed (local config unchanged; pass --skip-verify to save offline): ${(err as Error).message}`,
          { cause: err },
        );
      }
    }
    saveConfig({ baseUrl: normalizedUrl, adminToken }, deps.configPath);
    out(`Saved gateway config: ${normalizedUrl}`);
    return;
  }

  const { config: cfg, source } = loadConfigWithSource(deps.configPath, deps.env);
  const client = new MshareClient(cfg, deps.fetchImpl);

  if (command === "whoami") {
    const { items, workerVersion } = await client.listWithMeta();
    const updateResult = await checkForUpdates({
      currentCliVersion,
      workerVersion,
      cachePath: defaultUpdateCachePath(deps.configPath),
      env: deps.env,
      fetchImpl: deps.fetchImpl,
      nowMs: deps.nowMs,
    });
    const latestVersion =
      updateResult && (updateResult.cliOutdated || updateResult.workerOutdated)
        ? updateResult.latestVersion
        : undefined;
    if (asJson) {
      out(
        JSON.stringify({
          baseUrl: cfg.baseUrl,
          source,
          authenticated: true,
          shares: items.length,
          cliVersion: currentCliVersion,
          ...(workerVersion ? { workerVersion } : {}),
          updateAvailable: Boolean(latestVersion),
          ...(latestVersion ? { latestVersion } : {}),
        }),
      );
      return;
    }
    out(`URL:     ${cfg.baseUrl}`);
    out(`Source:  ${source}`);
    out(`CLI:     v${currentCliVersion}`);
    if (workerVersion) {
      out(`Worker:  v${workerVersion}`);
    }
    out(`Status:  ok (${items.length} shares)`);
    for (const hint of formatUpdateHints(updateResult, currentCliVersion, workerVersion)) {
      errOut(hint);
    }
    return;
  }

  if (command === "deploy") {
    const targetPath = positionals[0];
    const slug = getStringFlag(flags, "slug");
    if (!targetPath || !slug) {
      throw new Error(
        "Usage: mshare deploy <dir-or-html> --slug <name> [--mode token|password|public] [--ttl 7d]",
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
      throw new Error(`No uploadable static files found in: ${targetPath}`);
    }
    const rev = (deps.revGenerator ?? (() => `r_${randomHex(4)}`))();
    const uploadResults = await runWithConcurrency(files, DEFAULT_CONCURRENCY, (file) =>
      client.uploadFile(slug, rev, file),
    );
    const failedUpload = uploadResults.find((r) => r.status === "rejected");
    if (failedUpload) {
      throw failedUpload.reason;
    }
    const description = getDescriptionFlag(flags);
    const view = await client.commit(slug, {
      rev,
      description,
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
    out(`Deployed (${files.length} files)`);
    out(`URL:     ${view.shareUrl}`);
    if (view.description) {
      out(`Desc:    ${view.description}`);
    }
    out(`Mode:    ${view.mode}`);
    if (view.indexable) {
      out(`Index:   indexable`);
    }
    if (view.mode === "password" && view.token) {
      out(`Token:   ${view.token}`);
    }
    out(`Expires: ${view.expiresAt ?? "never"}`);
    await maybeEmitUpdateHints();
    return;
  }

  if (command === "list") {
    const statusFilter = getStringFlag(flags, "status");
    if (statusFilter && !["active", "expired", "disabled"].includes(statusFilter)) {
      throw new Error(
        `Invalid status filter: ${statusFilter} (expected: active | expired | disabled)`,
      );
    }
    const { items, workerVersion } = await client.listWithMeta();
    const filtered = statusFilter
      ? items.filter((it) => getShareStatus(it) === statusFilter)
      : items;
    if (asJson) {
      out(JSON.stringify({ items: filtered }));
      return;
    }
    if (filtered.length === 0) {
      out("No shares found.");
      await maybeEmitUpdateHints(workerVersion);
      return;
    }
    for (const it of filtered) {
      const status = getShareStatus(it);
      const descSuffix = it.description ? `\t${it.description}` : "";
      out(
        `${it.slug}\t${status}\t${it.mode}\t${it.expiresAt ?? "never"}\t${it.shareUrl}${descSuffix}`,
      );
    }
    await maybeEmitUpdateHints(workerVersion);
    return;
  }

  if (command === "info") {
    const slug = positionals[0];
    if (!slug) {
      throw new Error("Usage: mshare info <slug> [--json]");
    }
    const view = await client.get(slug);
    if (asJson) {
      out(JSON.stringify(view));
      return;
    }
    out(`Slug:      ${view.slug}`);
    if (view.description) {
      out(`Desc:      ${view.description}`);
    }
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
      throw new Error("Usage: mshare rotate <slug> | --all [--json]");
    }
    if (!rotateAll) {
      const view = await client.update(slug, { rotateToken: true });
      if (asJson) {
        out(JSON.stringify(view));
        return;
      }
      out(`Rotated ${view.slug}: ${view.shareUrl}`);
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
        out("No active protected shares to rotate.");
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
        out(`Rotated ${view.slug}: ${view.shareUrl}${suffix}`);
      }
    }
    if (failed.length > 0) {
      const summary = failed.map((f) => `${f.slug} (${f.error})`).join(", ");
      throw new Error(`Failed to rotate some shares: ${summary}`);
    }
    return;
  }

  if (command === "update") {
    const slug = positionals[0];
    if (!slug) {
      throw new Error(
        "Usage: mshare update <slug> [--ttl 14d] [--mode token|password|public] [--rotate-token]",
      );
    }
    const indexable = getIndexableFlag(flags);
    const description = getDescriptionFlag(flags);
    const view = await client.update(slug, {
      description,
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
    out(`Updated ${view.slug}: ${view.shareUrl} (expires: ${view.expiresAt ?? "never"})`);
    if (view.mode === "password" && view.token) {
      out(`Token: ${view.token}`);
    }
    return;
  }

  if (command === "revoke") {
    const slug = positionals[0];
    if (!slug) throw new Error("Usage: mshare revoke <slug>");
    await client.revoke(slug);
    out(`Revoked ${slug}`);
    return;
  }

  if (command === "delete") {
    const slug = positionals[0];
    if (!slug) throw new Error("Usage: mshare delete <slug>");
    const res = await client.delete(slug);
    out(`Deleted ${res.slug} (${res.deletedFiles} files removed)`);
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
        out("No expired shares found.");
      }
      return;
    }
    if (dryRun) {
      const slugs = expiredItems.map((it) => it.slug);
      if (asJson) {
        out(JSON.stringify({ dryRun: true, candidates: slugs }));
      } else {
        out(`Would prune ${slugs.length} expired shares: ${slugs.join(", ")}`);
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
      out(`Pruned ${deleted.length} expired shares (${totalFiles} files removed)`);
    }
    if (failed.length > 0) {
      const summary = failed.map((f) => `${f.slug} (${f.error})`).join(", ");
      throw new Error(`Failed to prune some expired shares: ${summary}`);
    }
    return;
  }

  throw new Error(`Unknown command: ${command} (run "mshare --help" for usage)`);
}
