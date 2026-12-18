import { readFileSync } from "node:fs";
import { defineConfig } from "vitest/config";

const PORTAL_TEXT_PREFIX = "\0portal-text:";
const PORTAL_TEXT_SUFFIX = ".mjs";

function isPortalTextAsset(path: string): boolean {
  return path.endsWith(".html") || path.endsWith(".css") || path.endsWith(".portal.js");
}

export default defineConfig({
  plugins: [
    {
      name: "portal-text-loader",
      enforce: "pre",
      async resolveId(source, importer, options) {
        if (!isPortalTextAsset(source)) {
          return null;
        }
        const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
        if (!resolved) {
          return null;
        }
        return `${PORTAL_TEXT_PREFIX}${resolved.id}${PORTAL_TEXT_SUFFIX}`;
      },
      load(id) {
        if (!id.startsWith(PORTAL_TEXT_PREFIX) || !id.endsWith(PORTAL_TEXT_SUFFIX)) {
          return null;
        }
        const filePath = id.slice(PORTAL_TEXT_PREFIX.length, -PORTAL_TEXT_SUFFIX.length);
        const content = readFileSync(filePath, "utf8");
        return `export default ${JSON.stringify(content)};`;
      },
    },
  ],
  test: {
    environment: "node",
    include: ["worker/src/**/*.test.ts", "cli/src/**/*.test.ts"],
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      include: ["worker/src/**/*.ts", "cli/src/**/*.ts"],
      exclude: ["**/*.test.ts", "**/*.d.ts", "worker/src/env.ts"],
      thresholds: {
        lines: 100,
        branches: 100,
        functions: 100,
        statements: 100,
      },
    },
  },
});
