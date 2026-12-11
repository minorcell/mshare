import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** CLI 本地持久化配置（仅存网关地址与 ADMIN_TOKEN） */
export interface CliConfig {
  baseUrl: string;
  adminToken: string;
}

/** 返回默认配置文件路径：~/.config/mshare/config.json */
export function defaultConfigPath(home = homedir()): string {
  return join(home, ".config", "mshare", "config.json");
}

/**
 * 读取配置：环境变量（MSHARE_URL / MSHARE_ADMIN_TOKEN）优先于本地配置文件。
 */
export function loadConfig(
  configPath = defaultConfigPath(),
  env: Record<string, string | undefined> = process.env,
): CliConfig {
  let fileCfg: Partial<CliConfig> = {};
  try {
    fileCfg = JSON.parse(readFileSync(configPath, "utf-8")) as Partial<CliConfig>;
  } catch {
    // 文件不存在或不可读时仅回退到环境变量
  }

  const baseUrl = (env.MSHARE_URL ?? fileCfg.baseUrl ?? "").replace(/\/+$/, "");
  const adminToken = env.MSHARE_ADMIN_TOKEN ?? fileCfg.adminToken ?? "";

  if (!baseUrl || !adminToken) {
    throw new Error("缺少网关配置，请先执行 mshare login 或设置 MSHARE_URL 与 MSHARE_ADMIN_TOKEN");
  }
  return { baseUrl, adminToken };
}

/** 将网关地址与管理员口令写入本地配置文件（权限 0600） */
export function saveConfig(cfg: CliConfig, configPath = defaultConfigPath()): void {
  mkdirSync(dirname(configPath), { recursive: true });
  const normalized: CliConfig = {
    baseUrl: cfg.baseUrl.replace(/\/+$/, ""),
    adminToken: cfg.adminToken,
  };
  writeFileSync(configPath, `${JSON.stringify(normalized, null, 2)}\n`, { mode: 0o600 });
}
