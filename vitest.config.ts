import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    {
      name: "html-text-loader",
      transform(code, id) {
        if (id.endsWith(".html")) {
          return { code: `export default ${JSON.stringify(code)};`, map: null };
        }
        return null;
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
