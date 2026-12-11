import { randomHex } from "../../worker/src/crypto.ts";
import type { ShareMode } from "../../worker/src/share.ts";
import { MshareClient } from "./client.ts";
import { loadConfig, saveConfig, type CliConfig } from "./config.ts";
import { collectFiles } from "./files.ts";

export interface CliRuntimeDeps {
  configPath?: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  stdout?: (line: string) => void;
  revGenerator?: () => string;
}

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

/** 执行 mshare CLI 命令主逻辑 */
export async function runCli(argv: string[], deps: CliRuntimeDeps = {}): Promise<void> {
  const out = deps.stdout ?? ((line: string) => console.log(line));
  const { command, positionals, flags } = parseCliArgs(argv);

  if (command === "help" || command === "--help" || command === "-h") {
    out("用法: mshare <login|deploy|list|update|revoke|delete> [选项]");
    return;
  }

  if (command === "login") {
    const baseUrl = getStringFlag(flags, "url") ?? positionals[0];
    const adminToken = getStringFlag(flags, "token") ?? positionals[1];
    if (!baseUrl || !adminToken) {
      throw new Error("用法: mshare login --url https://<your-domain> --token <ADMIN_TOKEN>");
    }
    saveConfig({ baseUrl, adminToken }, deps.configPath);
    out(`已保存网关配置: ${baseUrl.replace(/\/+$/, "")}`);
    return;
  }

  const cfg: CliConfig = loadConfig(deps.configPath, deps.env);
  const client = new MshareClient(cfg, deps.fetchImpl);

  if (command === "deploy") {
    const targetPath = positionals[0];
    const slug = getStringFlag(flags, "slug");
    if (!targetPath || !slug) {
      throw new Error(
        "用法: mshare deploy <dir-or-html> --slug <name> [--mode token|password|public] [--ttl 7d]",
      );
    }
    const files = collectFiles(targetPath);
    if (files.length === 0) {
      throw new Error(`目录下没有可上传的静态文件: ${targetPath}`);
    }
    const rev = (deps.revGenerator ?? (() => `r_${randomHex(4)}`))();
    await Promise.all(files.map((file) => client.uploadFile(slug, rev, file)));
    const mode: ShareMode | undefined = flags.public
      ? "public"
      : (getStringFlag(flags, "mode") as ShareMode | undefined);
    const view = await client.commit(slug, {
      rev,
      mode,
      ttl: getStringFlag(flags, "ttl"),
      spa: Boolean(flags.spa),
      token: getStringFlag(flags, "token"),
      rotateToken: Boolean(flags["rotate-token"]),
    });
    out(`发布成功 (${files.length} 个文件)`);
    out(`URL:     ${view.shareUrl}`);
    out(`Mode:    ${view.mode}`);
    out(`Expires: ${view.expiresAt ?? "never"}`);
    return;
  }

  if (command === "list") {
    const items = await client.list();
    if (items.length === 0) {
      out("暂无分享项");
      return;
    }
    for (const it of items) {
      const status = !it.enabled ? "disabled" : it.expired ? "expired" : "active";
      out(`${it.slug}\t${status}\t${it.mode}\t${it.expiresAt ?? "never"}\t${it.shareUrl}`);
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
    const view = await client.update(slug, {
      mode: getStringFlag(flags, "mode") as ShareMode | undefined,
      ttl: getStringFlag(flags, "ttl"),
      rotateToken: Boolean(flags["rotate-token"]),
      token: getStringFlag(flags, "token"),
      enabled: flags.enable ? true : undefined,
      spa: flags.spa ? true : undefined,
    });
    out(`已更新 ${view.slug}: ${view.shareUrl} (expires: ${view.expiresAt ?? "never"})`);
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

  throw new Error(`未知命令: ${command}`);
}
