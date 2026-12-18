import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isNewerVersion, parseStableSemver } from "../../worker/src/semver.ts";
import { defaultConfigPath } from "./config.ts";

export const UPDATE_CHECK_TTL_MS = 24 * 3600 * 1000;
export const NPM_LATEST_URL = "https://registry.npmjs.org/@minorcell/mshare/latest";
export const RELEASES_LATEST_URL = "https://github.com/minorcell/mshare/releases/latest";

export interface UpdateCache {
  checkedAt: number;
  latestVersion: string;
}

export interface UpdateCheckResult {
  latestVersion: string;
  cliOutdated: boolean;
  workerOutdated: boolean;
}

export interface CheckForUpdatesOptions {
  currentCliVersion: string;
  workerVersion?: string;
  cachePath?: string;
  env?: Record<string, string | undefined>;
  fetchImpl?: typeof fetch;
  nowMs?: number;
  timeoutMs?: number;
}

function isTruthyFlag(raw: string | undefined): boolean {
  const val = (raw ?? "").trim().toLowerCase();
  return val === "1" || val === "true";
}

/** Return true when update checks are opted out via MSHARE_NO_UPDATE_CHECK or CI. */
export function isUpdateCheckSuppressed(
  env: Record<string, string | undefined> = process.env,
): boolean {
  return isTruthyFlag(env.MSHARE_NO_UPDATE_CHECK) || isTruthyFlag(env.CI);
}

/** Return update-check cache file path alongside config.json. */
export function defaultUpdateCachePath(configPath = defaultConfigPath()): string {
  return join(dirname(configPath), "update-check.json");
}

function readCachedLatestVersion(cachePath: string, nowMs: number): string | null {
  try {
    const raw = JSON.parse(readFileSync(cachePath, "utf-8")) as Partial<UpdateCache>;
    if (
      typeof raw.checkedAt === "number" &&
      nowMs - raw.checkedAt < UPDATE_CHECK_TTL_MS &&
      typeof raw.latestVersion === "string" &&
      parseStableSemver(raw.latestVersion)
    ) {
      return raw.latestVersion.replace(/^v/i, "");
    }
  } catch {
    // Missing or corrupt cache file is ignored cleanly
  }
  return null;
}

function writeCachedLatestVersion(cachePath: string, latestVersion: string, nowMs: number): void {
  try {
    mkdirSync(dirname(cachePath), { recursive: true });
    const payload: UpdateCache = { checkedAt: nowMs, latestVersion };
    writeFileSync(cachePath, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600 });
  } catch {
    // Never fail a CLI command if cache directory is read-only
  }
}

async function fetchLatestNpmVersion(
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<string | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, timeoutMs);
  let version: string | null = null;
  try {
    const res = await fetchImpl(NPM_LATEST_URL, {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (res.ok) {
      const data = (await res.json()) as { version?: unknown };
      if (typeof data.version === "string" && parseStableSemver(data.version)) {
        version = data.version.replace(/^v/i, "");
      }
    }
  } catch {
    version = null;
  }
  clearTimeout(timer);
  return version;
}

/**
 * Non-blocking, 24h-cached version check against npm registry.
 * Never throws on offline or rate-limited environments.
 */
export async function checkForUpdates(
  opts: CheckForUpdatesOptions,
): Promise<UpdateCheckResult | null> {
  const env = opts.env ?? process.env;
  if (isUpdateCheckSuppressed(env)) {
    return null;
  }

  const nowMs = opts.nowMs ?? Date.now();
  const cachePath = opts.cachePath ?? defaultUpdateCachePath();
  let latestVersion = readCachedLatestVersion(cachePath, nowMs);

  if (!latestVersion) {
    latestVersion = await fetchLatestNpmVersion(opts.fetchImpl ?? fetch, opts.timeoutMs ?? 1500);
    if (!latestVersion) {
      return null;
    }
    writeCachedLatestVersion(cachePath, latestVersion, nowMs);
  }

  return {
    latestVersion,
    cliOutdated: isNewerVersion(latestVersion, opts.currentCliVersion),
    workerOutdated: isNewerVersion(latestVersion, opts.workerVersion),
  };
}

/** Format human-readable update hints for stderr output. */
export function formatUpdateHints(
  result: UpdateCheckResult | null,
  currentCliVersion: string,
  workerVersion?: string,
): string[] {
  if (!result) return [];
  const hints: string[] = [];
  if (result.cliOutdated) {
    hints.push(
      `Update available for mshare CLI: v${currentCliVersion} -> v${result.latestVersion} (run: npm install -g @minorcell/mshare@latest)`,
    );
  }
  if (result.workerOutdated && workerVersion) {
    hints.push(
      `Update available for mshare Worker: v${workerVersion} -> v${result.latestVersion} (see: ${RELEASES_LATEST_URL})`,
    );
  }
  return hints;
}
