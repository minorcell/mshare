import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const LOCAL_CONFIG = "wrangler.local.jsonc";

function hasExplicitConfigFlag(args) {
  return args.some(
    (arg) =>
      arg === "--config" || arg === "-c" || arg.startsWith("--config=") || arg.startsWith("-c="),
  );
}

/**
 * Resolve wrangler CLI arguments so local `pnpm dev:worker` and `pnpm deploy:worker`
 * automatically use `wrangler.local.jsonc` when present (avoiding accidental overwrites
 * of production `ADMIN_HOST` / `SHARE_ORIGIN` / custom domains with template `wrangler.jsonc`).
 */
export function resolveWranglerArgs(
  subcommand,
  extraArgs = [],
  hasLocalConfig = existsSync(resolve(LOCAL_CONFIG)),
) {
  if (hasExplicitConfigFlag(extraArgs) || !hasLocalConfig) {
    return [subcommand, ...extraArgs];
  }
  return [subcommand, "--config", LOCAL_CONFIG, ...extraArgs];
}

const isDirectRun =
  Boolean(process.argv[1]) && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;

if (isDirectRun) {
  const [subcommand, ...extraArgs] = process.argv.slice(2);
  if (!subcommand) {
    console.error("Usage: node scripts/wrangler-run.mjs <dev|deploy> [wrangler-args...]");
    process.exit(1);
  }
  const hasLocal = existsSync(resolve(LOCAL_CONFIG));
  const args = resolveWranglerArgs(subcommand, extraArgs, hasLocal);
  if (!hasExplicitConfigFlag(extraArgs)) {
    console.log(
      `[mshare] wrangler ${subcommand} using ${hasLocal ? LOCAL_CONFIG : "wrangler.jsonc"}`,
    );
  }
  const result = spawnSync("wrangler", args, { stdio: "inherit" });
  if (result.error) {
    console.error(result.error.message);
    process.exit(1);
  }
  process.exit(result.status ?? 1);
}
