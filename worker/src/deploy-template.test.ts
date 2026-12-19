import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const DEPLOY_URL = "https://deploy.workers.cloudflare.com/?url=https://github.com/minorcell/mshare";
const DEPLOY_BUTTON_URL = "https://deploy.workers.cloudflare.com/button";

function readRepoFile(relativePath: string): string {
  return readFileSync(resolve(REPO_ROOT, relativePath), "utf8");
}

/**
 * Strips JSONC line comments, block comments, and trailing commas outside string literals
 * so the result can be parsed by standard `JSON.parse`.
 */
function parseJsonc(raw: string): unknown {
  let stripped = "";
  let inString = false;
  let escaping = false;

  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    const next = raw[i + 1];

    if (inString) {
      stripped += ch;
      if (escaping) {
        escaping = false;
      } else if (ch === "\\") {
        escaping = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
      stripped += ch;
      continue;
    }

    if (ch === "/" && next === "/") {
      i += 2;
      while (i < raw.length && raw[i] !== "\n") {
        i += 1;
      }
      if (i < raw.length) {
        stripped += "\n";
      }
      continue;
    }

    if (ch === "/" && next === "*") {
      i += 2;
      while (i < raw.length && !(raw[i] === "*" && raw[i + 1] === "/")) {
        i += 1;
      }
      i += 1;
      continue;
    }

    stripped += ch;
  }

  const withoutTrailingCommas = stripped.replace(/,\s*([}\]])/g, "$1");
  return JSON.parse(withoutTrailingCommas);
}

interface WranglerTemplateConfig {
  name?: string;
  main?: string;
  workers_dev?: boolean;
  routes?: unknown;
  rules?: Array<{ type?: string; globs?: string[]; fallthrough?: boolean }>;
  kv_namespaces?: Array<{ binding?: string; id?: string; preview_id?: string }>;
  r2_buckets?: Array<{ binding?: string; bucket_name?: string }>;
  triggers?: { crons?: string[] };
  ratelimits?: Array<{
    name?: string;
    namespace_id?: string;
    simple?: { limit?: number; period?: number };
  }>;
  vars?: Record<string, unknown>;
}

interface PackageJson {
  cloudflare?: {
    bindings?: Record<string, { description?: string }>;
  };
}

describe("one-click Deploy to Cloudflare template and CI contract", () => {
  it("commits a valid auto-provisioning wrangler.jsonc with no personal domain or hardcoded KV id", () => {
    const raw = readRepoFile("wrangler.jsonc");
    expect(raw).not.toContain("minorcell.dev");

    const config = parseJsonc(raw) as WranglerTemplateConfig;
    expect(config.main).toBe("worker/src/index.ts");
    expect(config.workers_dev).toBe(true);
    expect(config.routes).toBeUndefined();
    expect(config.vars?.ADMIN_TOKEN).toBeUndefined();
    expect(config.vars?.ADMIN_SECRET).toBeUndefined();

    expect(config.rules).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "Text",
          globs: expect.arrayContaining(["**/*.html", "**/*.css", "**/*.portal.js"]),
        }),
      ]),
    );

    const exampleConfig = parseJsonc(
      readRepoFile("wrangler.example.jsonc"),
    ) as WranglerTemplateConfig;
    expect(exampleConfig.rules).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "Text",
          globs: expect.arrayContaining(["**/*.html", "**/*.css", "**/*.portal.js"]),
        }),
      ]),
    );

    const sharesKv = config.kv_namespaces?.find((ns) => ns.binding === "SHARES_KV");
    expect(sharesKv).toBeDefined();
    expect(sharesKv).not.toHaveProperty("id");
    expect(sharesKv).not.toHaveProperty("preview_id");

    const assetsR2 = config.r2_buckets?.find((bucket) => bucket.binding === "ASSETS_R2");
    expect(assetsR2).toBeDefined();
    expect(typeof assetsR2?.bucket_name).toBe("string");
    expect(assetsR2?.bucket_name?.length).toBeGreaterThan(0);

    expect(Array.isArray(config.triggers?.crons)).toBe(true);
    expect(config.triggers?.crons?.length).toBeGreaterThan(0);

    const rateLimitNames = new Set(config.ratelimits?.map((rl) => rl.name));
    expect(rateLimitNames).toEqual(
      new Set(["UNLOCK_RATE_LIMITER", "API_AUTH_RATE_LIMITER", "MISS_RATE_LIMITER"]),
    );
    for (const rl of config.ratelimits ?? []) {
      expect(typeof rl.namespace_id).toBe("string");
      expect(rl.simple?.limit).toBeGreaterThan(0);
      expect(rl.simple?.period).toBeGreaterThan(0);
    }
  });

  it("declares ADMIN_TOKEN and ADMIN_SECRET with empty values in .dev.vars.example", () => {
    const raw = readRepoFile(".dev.vars.example");
    const entries = new Map<string, string>();

    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        continue;
      }
      const eqIndex = trimmed.indexOf("=");
      expect(eqIndex).toBeGreaterThan(0);
      const key = trimmed.slice(0, eqIndex).trim();
      const rawValue = trimmed.slice(eqIndex + 1);
      const valueWithoutComment = rawValue.replace(/\s*#.*$/, "").trim();
      entries.set(key, valueWithoutComment);
    }

    expect(entries.has("ADMIN_TOKEN")).toBe(true);
    expect(entries.has("ADMIN_SECRET")).toBe(true);
    expect(entries.get("ADMIN_TOKEN")).toBe("");
    expect(entries.get("ADMIN_SECRET")).toBe("");
  });

  it("documents all required bindings in package.json cloudflare.bindings", () => {
    const pkg = JSON.parse(readRepoFile("package.json")) as PackageJson;
    const bindings = pkg.cloudflare?.bindings;
    expect(bindings).toBeDefined();

    for (const bindingName of ["ADMIN_TOKEN", "ADMIN_SECRET", "SHARES_KV", "ASSETS_R2"]) {
      const description = bindings?.[bindingName]?.description;
      expect(typeof description).toBe("string");
      expect(description?.trim().length).toBeGreaterThan(0);
    }
  });

  it("ignores local/deploy overrides and .dev.vars in .gitignore without ignoring wrangler.jsonc", () => {
    const lines = readRepoFile(".gitignore")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && !line.startsWith("#"));

    expect(lines).toContain("wrangler.local.jsonc");
    expect(lines).toContain("wrangler.deploy.jsonc");
    expect(lines).toContain(".dev.vars");
    expect(lines).not.toContain("wrangler.jsonc");
    expect(lines).not.toContain("/wrangler.jsonc");
  });

  it("generates wrangler.deploy.jsonc unconditionally and passes --config in release workflow", () => {
    const workflow = readRepoFile(".github/workflows/release.yml");

    expect(workflow).not.toContain("hashFiles('wrangler.jsonc')");
    expect(workflow).not.toContain('hashFiles("wrangler.jsonc")');
    expect(workflow).toContain("cat > wrangler.deploy.jsonc");
    expect(workflow).toContain('["**/*.html", "**/*.css", "**/*.portal.js"]');
    expect(workflow).toContain("command: deploy --config wrangler.deploy.jsonc");
  });

  it("keeps pnpm-workspace.yaml compatible with pnpm v9 on Cloudflare Workers Builds", () => {
    const workspaceYaml = readRepoFile("pnpm-workspace.yaml");
    expect(workspaceYaml).toMatch(/^packages:\s*\n\s*-\s*["']?\.["']?/m);
    expect(workspaceYaml).toContain("esbuild: true");
  });

  it("exposes the official Deploy to Cloudflare URL across docs and landing site", () => {
    for (const file of ["README.md", "README.zh-CN.md", "site/index.html", "site/llms.txt"]) {
      const content = readRepoFile(file);
      expect(content, `${file} should include official Deploy to Cloudflare URL`).toContain(
        DEPLOY_URL,
      );
    }

    for (const file of ["README.md", "README.zh-CN.md", "site/index.html"]) {
      const content = readRepoFile(file);
      expect(content, `${file} should reference the official Cloudflare deploy button`).toContain(
        DEPLOY_BUTTON_URL,
      );
    }
  });

  it("ships an opt-in upstream-sync workflow that guards minorcell/mshare and defaults to Upgrade PRs", () => {
    const workflow = readRepoFile(".github/workflows/sync-upstream.yml");
    expect(workflow).toContain("github.repository != 'minorcell/mshare'");
    expect(workflow).toContain("vars.ENABLE_UPSTREAM_SYNC == 'true'");
    expect(workflow).toContain("workflow_dispatch:");
    expect(workflow).toContain("gh pr create");
    expect(workflow).toContain("https://api.github.com/repos/minorcell/mshare/releases/latest");
  });

  it("prefers wrangler.local.jsonc automatically in pnpm deploy:worker and dev:worker when present", async () => {
    const pkg = JSON.parse(readRepoFile("package.json")) as {
      scripts?: Record<string, string>;
    };
    expect(pkg.scripts?.["dev:worker"]).toBe("node scripts/wrangler-run.mjs dev");
    expect(pkg.scripts?.["deploy:worker"]).toBe("node scripts/wrangler-run.mjs deploy");

    const scriptUrl = pathToFileURL(resolve(REPO_ROOT, "scripts/wrangler-run.mjs")).href;
    const { resolveWranglerArgs } = (await import(scriptUrl)) as {
      resolveWranglerArgs: (
        subcommand: string,
        extraArgs?: string[],
        hasLocalConfig?: boolean,
      ) => string[];
    };

    expect(resolveWranglerArgs("deploy", [], true)).toEqual([
      "deploy",
      "--config",
      "wrangler.local.jsonc",
    ]);
    expect(resolveWranglerArgs("dev", ["--port", "8787"], true)).toEqual([
      "dev",
      "--config",
      "wrangler.local.jsonc",
      "--port",
      "8787",
    ]);
    expect(resolveWranglerArgs("deploy", [], false)).toEqual(["deploy"]);
    expect(resolveWranglerArgs("deploy", ["--config", "custom.jsonc"], true)).toEqual([
      "deploy",
      "--config",
      "custom.jsonc",
    ]);
    expect(resolveWranglerArgs("deploy", ["-c=custom.jsonc"], true)).toEqual([
      "deploy",
      "-c=custom.jsonc",
    ]);
  });
});
