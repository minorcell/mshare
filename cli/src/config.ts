import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** CLI 本地持久化配置（仅存网关地址与 ADMIN_TOKEN） */
export interface CliConfig {
  baseUrl: string;
  adminToken: string;
}

export type ConfigSource = "env" | "file" | "mixed";

/** 返回默认配置文件路径：~/.config/mshare/config.json */
export function defaultConfigPath(home = homedir()): string {
  return join(home, ".config", "mshare", "config.json");
}

/**
 * 读取配置并返回生效来源：环境变量（MSHARE_URL / MSHARE_ADMIN_TOKEN）优先于本地配置文件。
 */
export function loadConfigWithSource(
  configPath = defaultConfigPath(),
  env: Record<string, string | undefined> = process.env,
): { config: CliConfig; source: ConfigSource } {
  let fileCfg: Partial<CliConfig> = {};
  try {
    fileCfg = JSON.parse(readFileSync(configPath, "utf-8")) as Partial<CliConfig>;
  } catch {
    // 文件不存在或不可读时仅回退到环境变量
  }

  const urlFromEnv = Boolean(env.MSHARE_URL);
  const tokenFromEnv = Boolean(env.MSHARE_ADMIN_TOKEN);
  const baseUrl = (env.MSHARE_URL ?? fileCfg.baseUrl ?? "").replace(/\/+$/, "");
  const adminToken = env.MSHARE_ADMIN_TOKEN ?? fileCfg.adminToken ?? "";

  if (!baseUrl || !adminToken) {
    throw new Error(
      'Missing gateway config. Run "mshare login" or set MSHARE_URL and MSHARE_ADMIN_TOKEN.',
    );
  }

  const source: ConfigSource =
    urlFromEnv && tokenFromEnv ? "env" : urlFromEnv || tokenFromEnv ? "mixed" : "file";
  return { config: { baseUrl, adminToken }, source };
}

/**
 * 读取配置：环境变量（MSHARE_URL / MSHARE_ADMIN_TOKEN）优先于本地配置文件。
 */
export function loadConfig(
  configPath = defaultConfigPath(),
  env: Record<string, string | undefined> = process.env,
): CliConfig {
  return loadConfigWithSource(configPath, env).config;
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

/** 删除本地配置文件，返回是否实际删除 */
export function removeConfig(configPath = defaultConfigPath()): boolean {
  if (!existsSync(configPath)) return false;
  rmSync(configPath, { force: true });
  return true;
}
