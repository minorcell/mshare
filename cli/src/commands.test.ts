import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShareAdminView } from "../../worker/src/admin.ts";
import { parseCliArgs, runCli } from "./commands.ts";
import { loadConfig, saveConfig } from "./config.ts";

const ENV = {
  MSHARE_URL: "https://share.example.com",
  MSHARE_ADMIN_TOKEN: "admin-tok",
  MSHARE_NO_UPDATE_CHECK: "1",
};

function makeView(overrides: Partial<ShareAdminView> = {}): ShareAdminView {
  return {
    slug: "demo",
    description: "",
    activeRev: "r_1",
    mode: "token",
    token: "tok-1",
    shareUrl: "https://share.example.com/demo/?token=tok-1",
    expiresAt: "2026-06-08T00:00:00.000Z",
    enabled: true,
    expired: false,
    spa: false,
    indexable: false,
    visits: 0,
    createdAt: "2026-06-01T00:00:00.000Z",
    updatedAt: "2026-06-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("cli commands", () => {
  const tempDirs: string[] = [];

  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "mshare-cmd-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  describe("parseCliArgs", () => {
    it("解析命令、位置参数、键值 flag 与布尔 flag，空数组默认为 help", () => {
      expect(parseCliArgs([])).toEqual({ command: "help", positionals: [], flags: {} });
      expect(
        parseCliArgs(["deploy", "./dist", "--slug", "demo", "--spa", "--ttl", "7d", "--public"]),
      ).toEqual({
        command: "deploy",
        positionals: ["./dist"],
        flags: { slug: "demo", spa: true, ttl: "7d", public: true },
      });
    });
  });

  describe("help / version / 未知命令", () => {
    it("help / --help / -h 输出详细用法，默认使用 console.log", async () => {
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      await runCli(["help"]);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("Usage: mshare <command>"));

      const lines: string[] = [];
      await runCli(["--help"], { stdout: (l) => lines.push(l) });
      await runCli(["-h"], { stdout: (l) => lines.push(l) });
      expect(lines).toHaveLength(2);
      expect(lines[0]).toContain("prune");
      expect(lines[0]).toContain("rotate");
    });

    it("CLI --help output contains no CJK characters", async () => {
      const lines: string[] = [];
      await runCli(["--help"], { stdout: (l) => lines.push(l) });
      expect(lines).toHaveLength(1);
      expect(lines[0]).not.toMatch(/[\u4e00-\u9fff]/);
    });

    it("--version / -v / version 输出版本号", async () => {
      const lines: string[] = [];
      await runCli(["--version"], { stdout: (l) => lines.push(l) });
      await runCli(["-v"], { version: "0.2.0", stdout: (l) => lines.push(l) });
      await runCli(["version"], { version: "0.2.0", stdout: (l) => lines.push(l) });
      expect(lines[0]).toMatch(/^mshare v\d+\.\d+\.\d+/);
      expect(lines[1]).toBe("mshare v0.2.0");
      expect(lines[2]).toBe("mshare v0.2.0");
    });

    it("未知命令抛出错误", async () => {
      await expect(runCli(["unknown"], { env: ENV, stdout: () => {} })).rejects.toThrow(
        "Unknown command: unknown",
      );
    });
  });

  describe("login / whoami / logout", () => {
    it("login 默认校验远端连通性，支持 --skip-verify，校验失败不覆盖原配置", async () => {
      const dir = makeTempDir();
      const cfgPath = join(dir, "config.json");
      const lines: string[] = [];

      // 校验通过后写入
      await runCli(["login", "--url", "https://a.example.com/", "--token", "tok-a"], {
        configPath: cfgPath,
        fetchImpl: async () => new Response(JSON.stringify({ items: [] }), { status: 200 }),
        stdout: (l) => lines.push(l),
      });
      expect(loadConfig(cfgPath, {})).toEqual({
        baseUrl: "https://a.example.com",
        adminToken: "tok-a",
      });
      expect(lines[0]).toBe("Saved gateway config: https://a.example.com");

      // 校验失败时不覆盖已有配置
      await expect(
        runCli(["login", "https://bad.example.com", "wrong-tok"], {
          configPath: cfgPath,
          fetchImpl: async () =>
            new Response(JSON.stringify({ message: "Invalid admin token." }), { status: 401 }),
          stdout: () => {},
        }),
      ).rejects.toThrow("Gateway verification failed");
      expect(loadConfig(cfgPath, {})).toEqual({
        baseUrl: "https://a.example.com",
        adminToken: "tok-a",
      });

      // --skip-verify 离线写入（位置参数形式）
      await runCli(["login", "https://b.example.com", "tok-b", "--skip-verify"], {
        configPath: cfgPath,
        stdout: (l) => lines.push(l),
      });
      expect(loadConfig(cfgPath, {})).toEqual({
        baseUrl: "https://b.example.com",
        adminToken: "tok-b",
      });

      // --url 未带值被解析为布尔 true，触发 getStringFlag 返回 undefined 并抛错
      await expect(
        runCli(["login", "--url", "--token", "tok-c"], { configPath: cfgPath, stdout: () => {} }),
      ).rejects.toThrow("Usage: mshare login");
    });

    it("whoami 输出文本与 JSON 状态，logout 清理配置", async () => {
      const dir = makeTempDir();
      const cfgPath = join(dir, "config.json");
      saveConfig({ baseUrl: "https://share.example.com", adminToken: "tok-1" }, cfgPath);

      const lines: string[] = [];
      await runCli(["whoami"], {
        configPath: cfgPath,
        env: { MSHARE_NO_UPDATE_CHECK: "1" },
        version: "0.3.7",
        fetchImpl: async () =>
          new Response(JSON.stringify({ items: [makeView()], workerVersion: "0.3.7" }), {
            status: 200,
          }),
        stdout: (l) => lines.push(l),
      });
      expect(lines).toEqual([
        "URL:     https://share.example.com",
        "Source:  file",
        "CLI:     v0.3.7",
        "Worker:  v0.3.7",
        "Status:  ok (1 shares)",
      ]);

      const jsonLines: string[] = [];
      await runCli(["whoami", "--json"], {
        configPath: cfgPath,
        env: ENV,
        version: "0.3.7",
        fetchImpl: async () => new Response(JSON.stringify({ items: [] }), { status: 200 }),
        stdout: (l) => jsonLines.push(l),
      });
      expect(JSON.parse(jsonLines[0])).toEqual({
        baseUrl: "https://share.example.com",
        source: "env",
        authenticated: true,
        shares: 0,
        cliVersion: "0.3.7",
        updateAvailable: false,
      });

      // Update awareness: hints go strictly to stderr; --json exposes updateAvailable & latestVersion cleanly on stdout
      const errLines: string[] = [];
      const updLines: string[] = [];
      const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      await runCli(["whoami"], {
        configPath: cfgPath,
        env: {},
        version: "0.3.6",
        nowMs: 1_700_000_000_000,
        fetchImpl: async (url) => {
          if (String(url).includes("registry.npmjs.org")) {
            return new Response(JSON.stringify({ version: "0.4.0" }), { status: 200 });
          }
          return new Response(JSON.stringify({ items: [], workerVersion: "0.3.5" }), {
            status: 200,
          });
        },
        stdout: (l) => updLines.push(l),
        stderr: (l) => errLines.push(l),
      });
      expect(updLines).toContain("CLI:     v0.3.6");
      expect(updLines).toContain("Worker:  v0.3.5");
      expect(errLines).toEqual([
        "Update available for mshare CLI: v0.3.6 -> v0.4.0 (run: npm install -g @minorcell/mshare@latest)",
        "Update available for mshare Worker: v0.3.5 -> v0.4.0 (see: https://github.com/minorcell/mshare/releases/latest)",
      ]);

      // Default stderr fallback (console.error) on list when cached update exists
      await runCli(["list"], {
        configPath: cfgPath,
        env: {},
        version: "0.3.6",
        nowMs: 1_700_000_001_000,
        fetchImpl: async () =>
          new Response(JSON.stringify({ items: [], workerVersion: "0.3.5" }), { status: 200 }),
        stdout: () => {},
      });
      expect(errSpy).toHaveBeenCalledWith(
        expect.stringContaining("Update available for mshare CLI"),
      );

      // --json whoami returns workerVersion, updateAvailable, and latestVersion without polluting stdout
      const updJsonLines: string[] = [];
      const updJsonErr: string[] = [];
      await runCli(["whoami", "--json"], {
        configPath: cfgPath,
        env: {},
        version: "0.3.6",
        nowMs: 1_700_000_001_000,
        fetchImpl: async () =>
          new Response(JSON.stringify({ items: [makeView()], workerVersion: "0.3.5" }), {
            status: 200,
          }),
        stdout: (l) => updJsonLines.push(l),
        stderr: (l) => updJsonErr.push(l),
      });
      expect(updJsonErr).toEqual([]);
      expect(JSON.parse(updJsonLines[0])).toEqual({
        baseUrl: "https://share.example.com",
        source: "file",
        authenticated: true,
        shares: 1,
        cliVersion: "0.3.6",
        workerVersion: "0.3.5",
        updateAvailable: true,
        latestVersion: "0.4.0",
      });

      // CLI up-to-date while Worker is outdated still flags updateAvailable
      const workerOnlyJson: string[] = [];
      await runCli(["whoami", "--json"], {
        configPath: cfgPath,
        env: {},
        version: "0.4.0",
        nowMs: 1_700_000_001_000,
        fetchImpl: async () =>
          new Response(JSON.stringify({ items: [], workerVersion: "0.3.5" }), { status: 200 }),
        stdout: (l) => workerOnlyJson.push(l),
      });
      expect(JSON.parse(workerOnlyJson[0])).toMatchObject({
        cliVersion: "0.4.0",
        workerVersion: "0.3.5",
        updateAvailable: true,
        latestVersion: "0.4.0",
      });

      const logoutLines: string[] = [];
      await runCli(["logout"], { configPath: cfgPath, stdout: (l) => logoutLines.push(l) });
      await runCli(["logout"], { configPath: cfgPath, stdout: (l) => logoutLines.push(l) });
      expect(logoutLines).toEqual([
        "Removed local gateway config.",
        "No local gateway config found.",
      ]);
    });
  });

  describe("deploy", () => {
    it("校验必填参数与非空目录", async () => {
      const emptyDir = makeTempDir();
      await expect(runCli(["deploy"], { env: ENV, stdout: () => {} })).rejects.toThrow(
        "Usage: mshare deploy",
      );
      await expect(
        runCli(["deploy", emptyDir, "--slug", "demo"], { env: ENV, stdout: () => {} }),
      ).rejects.toThrow("No uploadable static files found in:");
    });

    it("上传文件并提交，支持 --public、默认 rev 生成器与永久有效期展示", async () => {
      const dir = makeTempDir();
      mkdirSync(join(dir, "sub"), { recursive: true });
      writeFileSync(join(dir, "index.html"), "<h1>hi</h1>");
      writeFileSync(join(dir, "sub", "a.css"), "body{}");

      const calls: Array<{ url: string; method?: string; body?: unknown }> = [];
      const fetchMock: typeof fetch = async (input, init) => {
        const url = String(input);
        calls.push({ url, method: init?.method, body: init?.body });
        if (url.endsWith("/commit")) {
          return new Response(
            JSON.stringify(
              makeView({
                mode: "public",
                token: "",
                expiresAt: null,
                shareUrl: "https://share.example.com/demo/",
              }),
            ),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      };

      const lines: string[] = [];
      await runCli(["deploy", dir, "--slug", "demo", "--public", "--spa"], {
        env: ENV,
        fetchImpl: fetchMock,
        stdout: (l) => lines.push(l),
      });

      expect(calls).toHaveLength(3);
      const commitBody = JSON.parse(calls[2].body as string);
      expect(commitBody.rev).toMatch(/^r_[0-9a-f]{8}$/);
      expect(commitBody.mode).toBe("public");
      expect(commitBody.spa).toBe(true);
      expect(lines).toContain("Deployed (2 files)");
      expect(lines).toContain("Expires: never");
    });

    it("password 模式额外输出 Token，并支持 --json 输出", async () => {
      const dir = makeTempDir();
      const html = join(dir, "page.html");
      writeFileSync(html, "<p>ok</p>");

      let commitPayload: Record<string, unknown> | undefined;
      const fetchMock: typeof fetch = async (input, init) => {
        if (String(input).endsWith("/commit")) {
          commitPayload = JSON.parse(init?.body as string);
          return new Response(
            JSON.stringify(
              makeView({
                mode: "password",
                token: "p123",
                shareUrl: "https://share.example.com/demo/",
              }),
            ),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      };

      const lines: string[] = [];
      await runCli(
        [
          "deploy",
          html,
          "--slug",
          "demo",
          "--mode",
          "password",
          "--ttl",
          "7d",
          "--token",
          "p123",
          "--rotate-token",
        ],
        {
          env: ENV,
          fetchImpl: fetchMock,
          revGenerator: () => "r_fixed",
          stdout: (l) => lines.push(l),
        },
      );

      expect(commitPayload).toEqual({
        rev: "r_fixed",
        mode: "password",
        ttl: "7d",
        spa: false,
        token: "p123",
        rotateToken: true,
      });
      expect(lines).toContain("Token:   p123");
      expect(lines).toContain("Expires: 2026-06-08T00:00:00.000Z");

      const jsonLines: string[] = [];
      await runCli(["deploy", html, "--slug", "demo", "--json"], {
        env: ENV,
        fetchImpl: fetchMock,
        revGenerator: () => "r_fixed",
        stdout: (l) => jsonLines.push(l),
      });
      expect(JSON.parse(jsonLines[0]).token).toBe("p123");
    });

    it("supports --public --indexable, --mode public --no-indexable, and fails fast before upload on invalid flag combinations", async () => {
      const dir = makeTempDir();
      writeFileSync(join(dir, "index.html"), "<h1>indexable</h1>");

      // --indexable without --public or --mode public must throw BEFORE uploading any files
      const neverCalledFetch = vi.fn<typeof fetch>();
      await expect(
        runCli(["deploy", dir, "--slug", "demo", "--indexable"], {
          env: ENV,
          fetchImpl: neverCalledFetch,
          stdout: () => {},
        }),
      ).rejects.toThrow("--indexable requires --mode public (or --public)");
      expect(neverCalledFetch).not.toHaveBeenCalled();

      await expect(
        runCli(["deploy", dir, "--slug", "demo", "--mode", "token", "--indexable"], {
          env: ENV,
          fetchImpl: neverCalledFetch,
          stdout: () => {},
        }),
      ).rejects.toThrow("--indexable requires --mode public (or --public)");
      expect(neverCalledFetch).not.toHaveBeenCalled();

      // Combining --indexable and --no-indexable throws conflict error BEFORE upload
      await expect(
        runCli(["deploy", dir, "--slug", "demo", "--public", "--indexable", "--no-indexable"], {
          env: ENV,
          fetchImpl: neverCalledFetch,
          stdout: () => {},
        }),
      ).rejects.toThrow("Cannot combine --indexable and --no-indexable");
      expect(neverCalledFetch).not.toHaveBeenCalled();

      // --public --indexable succeeds, sends indexable: true, and prints Index:   indexable
      let commitBody: Record<string, unknown> | undefined;
      const enableFetch: typeof fetch = async (input, init) => {
        if (String(input).endsWith("/commit")) {
          commitBody = JSON.parse(init?.body as string);
          return new Response(
            JSON.stringify(
              makeView({
                mode: "public",
                token: "",
                indexable: true,
                shareUrl: "https://share.example.com/demo/",
              }),
            ),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      };
      const enableLines: string[] = [];
      await runCli(["deploy", dir, "--slug", "demo", "--public", "--indexable"], {
        env: ENV,
        fetchImpl: enableFetch,
        revGenerator: () => "r_idx1",
        stdout: (l) => enableLines.push(l),
      });
      expect(commitBody?.mode).toBe("public");
      expect(commitBody?.indexable).toBe(true);
      expect(enableLines).toContain("Index:   indexable");

      // --mode public --no-indexable sends indexable: false and omits Index:   indexable
      let disableCommitBody: Record<string, unknown> | undefined;
      const disableFetch: typeof fetch = async (input, init) => {
        if (String(input).endsWith("/commit")) {
          disableCommitBody = JSON.parse(init?.body as string);
          return new Response(
            JSON.stringify(
              makeView({
                mode: "public",
                token: "",
                indexable: false,
                shareUrl: "https://share.example.com/demo/",
              }),
            ),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      };
      const disableLines: string[] = [];
      await runCli(["deploy", dir, "--slug", "demo", "--mode", "public", "--no-indexable"], {
        env: ENV,
        fetchImpl: disableFetch,
        revGenerator: () => "r_idx2",
        stdout: (l) => disableLines.push(l),
      });
      expect(disableCommitBody?.mode).toBe("public");
      expect(disableCommitBody?.indexable).toBe(false);
      expect(disableLines).not.toContain("Index:   indexable");
    });

    it("bounds concurrent file uploads to at most 6 in-flight requests and propagates upload failures cleanly", async () => {
      const dir = makeTempDir();
      for (let i = 0; i < 12; i += 1) {
        writeFileSync(join(dir, `file-${String(i).padStart(2, "0")}.txt`), `content-${i}`);
      }

      let inFlight = 0;
      let maxInFlight = 0;
      let uploadedCount = 0;

      const boundedFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.endsWith("/commit")) {
          return new Response(JSON.stringify(makeView({ slug: "demo" })), { status: 200 });
        }
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        await new Promise((resolve) => setTimeout(resolve, 10));
        inFlight -= 1;
        uploadedCount += 1;
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      };

      const lines: string[] = [];
      await runCli(["deploy", dir, "--slug", "demo"], {
        env: ENV,
        fetchImpl: boundedFetch,
        revGenerator: () => "r_pool",
        stdout: (l) => lines.push(l),
      });

      expect(uploadedCount).toBe(12);
      expect(maxInFlight).toBeLessThanOrEqual(6);
      expect(maxInFlight).toBe(6);
      expect(lines).toContain("Deployed (12 files)");

      // Upload failure propagates cleanly and does not call /commit
      let commitCalled = false;
      const failingFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.endsWith("/commit")) {
          commitCalled = true;
          return new Response(JSON.stringify(makeView()), { status: 200 });
        }
        if (url.endsWith("/file-07.txt")) {
          return new Response("disk full", { status: 500 });
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      };

      await expect(
        runCli(["deploy", dir, "--slug", "demo"], {
          env: ENV,
          fetchImpl: failingFetch,
          revGenerator: () => "r_fail",
          stdout: () => {},
        }),
      ).rejects.toThrow("Failed to upload file-07.txt (500): disk full");
      expect(commitCalled).toBe(false);
    });

    it('supports --description, --desc, clearing via --description "", Desc: output, and rejects combined --description + --desc', async () => {
      const dir = makeTempDir();
      writeFileSync(join(dir, "index.html"), "<h1>desc</h1>");

      // Reject combining --description and --desc
      await expect(
        runCli(["deploy", dir, "--slug", "demo", "--description", "a", "--desc", "b"], {
          env: ENV,
          fetchImpl: async () => new Response(JSON.stringify({ ok: true }), { status: 200 }),
          revGenerator: () => "r_conflict",
          stdout: () => {},
        }),
      ).rejects.toThrow("Cannot combine --description and --desc");

      // --description sends description and prints Desc: line
      const commitBodies: Array<Record<string, unknown>> = [];
      const deployFetch: typeof fetch = async (input, init) => {
        if (String(input).endsWith("/commit")) {
          const body = JSON.parse(init?.body as string) as Record<string, unknown>;
          commitBodies.push(body);
          return new Response(
            JSON.stringify(
              makeView({
                description: typeof body.description === "string" ? body.description : "",
              }),
            ),
            { status: 200 },
          );
        }
        return new Response(JSON.stringify({ ok: true }), { status: 200 });
      };

      const fullLines: string[] = [];
      await runCli(["deploy", dir, "--slug", "demo", "--description", "Q4 Growth Brief"], {
        env: ENV,
        fetchImpl: deployFetch,
        revGenerator: () => "r_d1",
        stdout: (l) => fullLines.push(l),
      });
      expect(commitBodies[0].description).toBe("Q4 Growth Brief");
      expect(fullLines).toContain("Desc:    Q4 Growth Brief");

      // --desc alias sends description and prints Desc: line
      const shortLines: string[] = [];
      await runCli(["deploy", dir, "--slug", "demo", "--desc", "Short alias note"], {
        env: ENV,
        fetchImpl: deployFetch,
        revGenerator: () => "r_d2",
        stdout: (l) => shortLines.push(l),
      });
      expect(commitBodies[1].description).toBe("Short alias note");
      expect(shortLines).toContain("Desc:    Short alias note");

      // --description "" clears description and omits Desc: line
      const clearLines: string[] = [];
      await runCli(["deploy", dir, "--slug", "demo", "--description", ""], {
        env: ENV,
        fetchImpl: deployFetch,
        revGenerator: () => "r_d3",
        stdout: (l) => clearLines.push(l),
      });
      expect(commitBodies[2].description).toBe("");
      expect(clearLines.some((l) => l.startsWith("Desc:"))).toBe(false);
    });
  });

  describe("list / info / rotate / update / revoke / delete / prune", () => {
    it("list 处理空列表、状态过滤、非法过滤与 --json", async () => {
      await expect(
        runCli(["list", "--status", "bogus"], { env: ENV, stdout: () => {} }),
      ).rejects.toThrow("Invalid status filter: bogus");

      const emptyLines: string[] = [];
      await runCli(["list"], {
        env: ENV,
        fetchImpl: async () => new Response(JSON.stringify({ items: [] }), { status: 200 }),
        stdout: (l) => emptyLines.push(l),
      });
      expect(emptyLines).toEqual(["No shares found."]);

      const items = [
        makeView({ slug: "a", enabled: true, expired: false, expiresAt: null }),
        makeView({
          slug: "b",
          enabled: true,
          expired: true,
          expiresAt: "2026-01-01T00:00:00.000Z",
        }),
        makeView({ slug: "c", enabled: false, expired: false }),
      ];
      const fetchItems: typeof fetch = async () =>
        new Response(JSON.stringify({ items }), { status: 200 });

      const lines: string[] = [];
      await runCli(["list"], { env: ENV, fetchImpl: fetchItems, stdout: (l) => lines.push(l) });
      expect(lines[0]).toContain("a\tactive\ttoken\tnever\t");
      expect(lines[1]).toContain("b\texpired\ttoken\t2026-01-01T00:00:00.000Z\t");
      expect(lines[2]).toContain("c\tdisabled\t");

      const filteredLines: string[] = [];
      await runCli(["list", "--status", "expired", "--json"], {
        env: ENV,
        fetchImpl: fetchItems,
        stdout: (l) => filteredLines.push(l),
      });
      expect(JSON.parse(filteredLines[0]).items.map((x: ShareAdminView) => x.slug)).toEqual(["b"]);
    });

    it("info fetches single share via GET /api/shares/:slug, formats fields, supports --json, and handles missing slug", async () => {
      await expect(runCli(["info"], { env: ENV, stdout: () => {} })).rejects.toThrow(
        "Usage: mshare info <slug>",
      );

      const records: Record<string, ShareAdminView> = {
        sec: makeView({
          slug: "sec",
          mode: "password",
          token: "pass-9",
          visits: 12,
          spa: true,
          indexable: false,
        }),
        pub: makeView({
          slug: "pub",
          mode: "public",
          token: "",
          expiresAt: null,
          indexable: true,
        }),
      };
      const requestedUrls: string[] = [];
      const fetchBySlug: typeof fetch = async (input) => {
        const url = String(input);
        requestedUrls.push(url);
        const match = /\/api\/shares\/([^/]+)$/.exec(url);
        const view = match ? records[match[1]] : undefined;
        if (!view) {
          return new Response(JSON.stringify({ error: "not_found", message: "Share not found." }), {
            status: 404,
          });
        }
        return new Response(JSON.stringify(view), { status: 200 });
      };

      await expect(
        runCli(["info", "missing"], { env: ENV, fetchImpl: fetchBySlug, stdout: () => {} }),
      ).rejects.toThrow(/Request failed \(404\)/);

      const secLines: string[] = [];
      await runCli(["info", "sec"], {
        env: ENV,
        fetchImpl: fetchBySlug,
        stdout: (l) => secLines.push(l),
      });
      expect(secLines).toContain("Slug:      sec");
      expect(secLines).toContain("Token:     pass-9");
      expect(secLines).toContain("Visits:    12");
      expect(secLines).toContain("SPA:       true");
      expect(secLines).toContain("Indexable: false");

      const pubLines: string[] = [];
      await runCli(["info", "pub"], {
        env: ENV,
        fetchImpl: fetchBySlug,
        stdout: (l) => pubLines.push(l),
      });
      expect(pubLines.some((l) => l.startsWith("Token:"))).toBe(false);
      expect(pubLines).toContain("Indexable: true");
      expect(pubLines).toContain("Expires:   never");

      const jsonLines: string[] = [];
      await runCli(["info", "sec", "--json"], {
        env: ENV,
        fetchImpl: fetchBySlug,
        stdout: (l) => jsonLines.push(l),
      });
      expect(JSON.parse(jsonLines[0]).visits).toBe(12);
      expect(requestedUrls).toEqual([
        "https://share.example.com/api/shares/missing",
        "https://share.example.com/api/shares/sec",
        "https://share.example.com/api/shares/pub",
        "https://share.example.com/api/shares/sec",
      ]);
    });

    it("rotate 支持单个轮换、password 输出、--all 批量轮换、空目标与部分失败", async () => {
      await expect(runCli(["rotate"], { env: ENV, stdout: () => {} })).rejects.toThrow(
        "Usage: mshare rotate <slug> | --all",
      );

      // 单个 token 模式与 --json
      const singleLines: string[] = [];
      await runCli(["rotate", "demo"], {
        env: ENV,
        fetchImpl: async () =>
          new Response(JSON.stringify(makeView({ slug: "demo", token: "new-t" })), { status: 200 }),
        stdout: (l) => singleLines.push(l),
      });
      expect(singleLines).toEqual(["Rotated demo: https://share.example.com/demo/?token=tok-1"]);

      const singlePassLines: string[] = [];
      await runCli(["rotate", "sec"], {
        env: ENV,
        fetchImpl: async () =>
          new Response(
            JSON.stringify(
              makeView({
                slug: "sec",
                mode: "password",
                token: "new-pass",
                shareUrl: "https://share.example.com/sec/",
              }),
            ),
            { status: 200 },
          ),
        stdout: (l) => singlePassLines.push(l),
      });
      expect(singlePassLines).toEqual([
        "Rotated sec: https://share.example.com/sec/",
        "Token: new-pass",
      ]);

      const singleJson: string[] = [];
      await runCli(["rotate", "demo", "--json"], {
        env: ENV,
        fetchImpl: async () => new Response(JSON.stringify(makeView()), { status: 200 }),
        stdout: (l) => singleJson.push(l),
      });
      expect(JSON.parse(singleJson[0]).slug).toBe("demo");

      // --all 无可轮换项（文本与 JSON）
      const noTargetFetch: typeof fetch = async () =>
        new Response(
          JSON.stringify({
            items: [
              makeView({ slug: "pub", mode: "public" }),
              makeView({ slug: "exp", expired: true }),
              makeView({ slug: "off", enabled: false }),
            ],
          }),
          { status: 200 },
        );
      const emptyRot: string[] = [];
      await runCli(["rotate", "--all"], {
        env: ENV,
        fetchImpl: noTargetFetch,
        stdout: (l) => emptyRot.push(l),
      });
      expect(emptyRot).toEqual(["No active protected shares to rotate."]);

      const emptyRotJson: string[] = [];
      await runCli(["rotate", "--all", "--json"], {
        env: ENV,
        fetchImpl: noTargetFetch,
        stdout: (l) => emptyRotJson.push(l),
      });
      expect(JSON.parse(emptyRotJson[0])).toEqual({ rotated: [], failed: [] });

      // --all 成功（含 token 和 password）与部分失败
      const allItems = [
        makeView({ slug: "t1", mode: "token" }),
        makeView({
          slug: "p1",
          mode: "password",
          token: "p-new",
          shareUrl: "https://share.example.com/p1/",
        }),
        makeView({ slug: "bad", mode: "token" }),
      ];
      const allFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.endsWith("/api/shares")) {
          return new Response(JSON.stringify({ items: allItems }), { status: 200 });
        }
        if (url.endsWith("/api/shares/bad")) {
          return new Response(JSON.stringify({ message: "boom" }), { status: 500 });
        }
        if (url.endsWith("/api/shares/p1")) {
          return new Response(JSON.stringify(allItems[1]), { status: 200 });
        }
        return new Response(JSON.stringify(allItems[0]), { status: 200 });
      };

      const allLines: string[] = [];
      await expect(
        runCli(["rotate", "--all"], {
          env: ENV,
          fetchImpl: allFetch,
          stdout: (l) => allLines.push(l),
        }),
      ).rejects.toThrow(/Failed to rotate some shares: bad \(.*boom/);
      expect(allLines[0]).toContain("Rotated t1:");
      expect(allLines[1]).toContain("(token: p-new)");

      // --all 全部成功且 --json
      const okAllFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.endsWith("/api/shares")) {
          return new Response(JSON.stringify({ items: [allItems[0]] }), { status: 200 });
        }
        return new Response(JSON.stringify(allItems[0]), { status: 200 });
      };
      const okAllJson: string[] = [];
      await runCli(["rotate", "--all", "--json"], {
        env: ENV,
        fetchImpl: okAllFetch,
        stdout: (l) => okAllJson.push(l),
      });
      expect(JSON.parse(okAllJson[0]).rotated).toHaveLength(1);
    });

    it("update 校验必填 slug、输出 password 口令并支持 --json", async () => {
      await expect(runCli(["update"], { env: ENV, stdout: () => {} })).rejects.toThrow(
        "Usage: mshare update",
      );

      const bodies: Array<Record<string, unknown>> = [];
      const fetchMock: typeof fetch = async (_input, init) => {
        bodies.push(JSON.parse(init?.body as string));
        if (bodies.length === 1) {
          return new Response(JSON.stringify(makeView({ expiresAt: null })), { status: 200 });
        }
        return new Response(
          JSON.stringify(
            makeView({
              mode: "password",
              token: "new-pass",
              shareUrl: "https://share.example.com/demo/",
              expiresAt: "2026-06-15T00:00:00.000Z",
            }),
          ),
          { status: 200 },
        );
      };

      const lines: string[] = [];
      await runCli(["update", "demo", "--ttl", "never", "--enable", "--spa", "--rotate-token"], {
        env: ENV,
        fetchImpl: fetchMock,
        stdout: (l) => lines.push(l),
      });
      expect(bodies[0]).toEqual({
        ttl: "never",
        rotateToken: true,
        enabled: true,
        spa: true,
      });
      expect(lines[0]).toContain("(expires: never)");

      await runCli(["update", "demo", "--mode", "password", "--token", "new-pass"], {
        env: ENV,
        fetchImpl: fetchMock,
        stdout: (l) => lines.push(l),
      });
      expect(bodies[1]).toEqual({
        mode: "password",
        rotateToken: false,
        token: "new-pass",
      });
      expect(lines).toContain("Token: new-pass");

      const jsonLines: string[] = [];
      await runCli(["update", "demo", "--ttl", "7d", "--json"], {
        env: ENV,
        fetchImpl: fetchMock,
        stdout: (l) => jsonLines.push(l),
      });
      expect(JSON.parse(jsonLines[0]).token).toBe("new-pass");
    });

    it("revoke 与 delete 校验必填 slug 并输出操作结果", async () => {
      await expect(runCli(["revoke"], { env: ENV, stdout: () => {} })).rejects.toThrow(
        "Usage: mshare revoke <slug>",
      );
      await expect(runCli(["delete"], { env: ENV, stdout: () => {} })).rejects.toThrow(
        "Usage: mshare delete <slug>",
      );

      const lines: string[] = [];
      await runCli(["revoke", "demo"], {
        env: ENV,
        fetchImpl: async () =>
          new Response(JSON.stringify(makeView({ enabled: false })), { status: 200 }),
        stdout: (l) => lines.push(l),
      });
      expect(lines[0]).toBe("Revoked demo");

      await runCli(["delete", "demo"], {
        env: ENV,
        fetchImpl: async () =>
          new Response(JSON.stringify({ ok: true, slug: "demo", deletedFiles: 5 }), {
            status: 200,
          }),
        stdout: (l) => lines.push(l),
      });
      expect(lines[1]).toBe("Deleted demo (5 files removed)");
    });

    it("prune 支持空列表、--dry-run、正式清理、--json 与部分失败", async () => {
      const noExpFetch: typeof fetch = async () =>
        new Response(JSON.stringify({ items: [makeView({ expired: false })] }), { status: 200 });

      const emptyText: string[] = [];
      await runCli(["prune"], {
        env: ENV,
        fetchImpl: noExpFetch,
        stdout: (l) => emptyText.push(l),
      });
      expect(emptyText).toEqual(["No expired shares found."]);

      const emptyJson: string[] = [];
      await runCli(["prune", "--json"], {
        env: ENV,
        fetchImpl: noExpFetch,
        stdout: (l) => emptyJson.push(l),
      });
      expect(JSON.parse(emptyJson[0])).toEqual({
        dryRun: false,
        deleted: [],
        totalFiles: 0,
        failed: [],
      });

      const expItems = [
        makeView({ slug: "exp-1", expired: true }),
        makeView({ slug: "exp-2", expired: true }),
        makeView({ slug: "live", expired: false }),
      ];
      const expFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.endsWith("/api/shares")) {
          return new Response(JSON.stringify({ items: expItems }), { status: 200 });
        }
        if (url.endsWith("/api/shares/exp-2")) {
          return new Response(JSON.stringify({ message: "r2 fail" }), { status: 500 });
        }
        return new Response(JSON.stringify({ ok: true, slug: "exp-1", deletedFiles: 4 }), {
          status: 200,
        });
      };

      // dry-run text & json
      const dryText: string[] = [];
      await runCli(["prune", "--dry-run"], {
        env: ENV,
        fetchImpl: expFetch,
        stdout: (l) => dryText.push(l),
      });
      expect(dryText).toEqual(["Would prune 2 expired shares: exp-1, exp-2"]);

      const dryJson: string[] = [];
      await runCli(["prune", "--dry-run", "--json"], {
        env: ENV,
        fetchImpl: expFetch,
        stdout: (l) => dryJson.push(l),
      });
      expect(JSON.parse(dryJson[0])).toEqual({ dryRun: true, candidates: ["exp-1", "exp-2"] });

      // partial failure
      const failText: string[] = [];
      await expect(
        runCli(["prune"], { env: ENV, fetchImpl: expFetch, stdout: (l) => failText.push(l) }),
      ).rejects.toThrow(/Failed to prune some expired shares: exp-2 \(.*r2 fail/);
      expect(failText).toEqual(["Pruned 1 expired shares (4 files removed)"]);

      // all succeed with --json
      const okPruneFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.endsWith("/api/shares")) {
          return new Response(JSON.stringify({ items: [expItems[0]] }), { status: 200 });
        }
        return new Response(JSON.stringify({ ok: true, slug: "exp-1", deletedFiles: 4 }), {
          status: 200,
        });
      };
      const okPruneJson: string[] = [];
      await runCli(["prune", "--json"], {
        env: ENV,
        fetchImpl: okPruneFetch,
        stdout: (l) => okPruneJson.push(l),
      });
      expect(JSON.parse(okPruneJson[0])).toEqual({
        dryRun: false,
        deleted: [{ slug: "exp-1", deletedFiles: 4 }],
        totalFiles: 4,
        failed: [],
      });

      // all fail (no deleted items in text mode)
      const allFailFetch: typeof fetch = async (input) => {
        const url = String(input);
        if (url.endsWith("/api/shares")) {
          return new Response(JSON.stringify({ items: [expItems[1]] }), { status: 200 });
        }
        return new Response(JSON.stringify({ message: "r2 fail" }), { status: 500 });
      };
      const zeroDelText: string[] = [];
      await expect(
        runCli(["prune"], {
          env: ENV,
          fetchImpl: allFailFetch,
          stdout: (l) => zeroDelText.push(l),
        }),
      ).rejects.toThrow(/Failed to prune some expired shares: exp-2 \(.*r2 fail/);
      expect(zeroDelText).toEqual([]);
    });

    it("update supports --indexable, --no-indexable, and rejects conflicting flags", async () => {
      const neverCalledFetch = vi.fn<typeof fetch>();
      await expect(
        runCli(["update", "pub", "--indexable", "--no-indexable"], {
          env: ENV,
          fetchImpl: neverCalledFetch,
          stdout: () => {},
        }),
      ).rejects.toThrow("Cannot combine --indexable and --no-indexable");
      expect(neverCalledFetch).not.toHaveBeenCalled();

      const payloads: Array<Record<string, unknown>> = [];
      const updateFetch: typeof fetch = async (_input, init) => {
        const body = JSON.parse(init?.body as string) as Record<string, unknown>;
        payloads.push(body);
        return new Response(
          JSON.stringify(
            makeView({
              slug: "pub",
              mode: "public",
              token: "",
              indexable: Boolean(body.indexable),
              shareUrl: "https://share.example.com/pub/",
            }),
          ),
          { status: 200 },
        );
      };

      const enableOut: string[] = [];
      await runCli(["update", "pub", "--indexable"], {
        env: ENV,
        fetchImpl: updateFetch,
        stdout: (l) => enableOut.push(l),
      });
      expect(payloads[0].indexable).toBe(true);

      const disableOut: string[] = [];
      await runCli(["update", "pub", "--no-indexable"], {
        env: ENV,
        fetchImpl: updateFetch,
        stdout: (l) => disableOut.push(l),
      });
      expect(payloads[1].indexable).toBe(false);
    });

    it('update supports --description, --desc, clearing via --description "", and rejects combined --description + --desc', async () => {
      const neverCalledFetch = vi.fn<typeof fetch>();
      await expect(
        runCli(["update", "demo", "--description", "a", "--desc", "b"], {
          env: ENV,
          fetchImpl: neverCalledFetch,
          stdout: () => {},
        }),
      ).rejects.toThrow("Cannot combine --description and --desc");
      expect(neverCalledFetch).not.toHaveBeenCalled();

      const payloads: Array<Record<string, unknown>> = [];
      const updateFetch: typeof fetch = async (_input, init) => {
        const body = JSON.parse(init?.body as string) as Record<string, unknown>;
        payloads.push(body);
        return new Response(
          JSON.stringify(
            makeView({
              description: typeof body.description === "string" ? body.description : "",
            }),
          ),
          { status: 200 },
        );
      };

      await runCli(["update", "demo", "--description", "Updated full"], {
        env: ENV,
        fetchImpl: updateFetch,
        stdout: () => {},
      });
      await runCli(["update", "demo", "--desc", "Updated short"], {
        env: ENV,
        fetchImpl: updateFetch,
        stdout: () => {},
      });
      await runCli(["update", "demo", "--description", ""], {
        env: ENV,
        fetchImpl: updateFetch,
        stdout: () => {},
      });

      expect(payloads.map((p) => p.description)).toEqual(["Updated full", "Updated short", ""]);
    });

    it("info prints Desc: when present and omits it when empty; list appends description only when present", async () => {
      const withDesc = makeView({
        slug: "noted",
        description: "Leadership Q4 review",
        shareUrl: "https://share.example.com/noted/?token=tok-1",
      });
      const withoutDesc = makeView({
        slug: "plain",
        description: "",
        shareUrl: "https://share.example.com/plain/?token=tok-1",
      });

      const fetchMock: typeof fetch = async (input) => {
        const url = String(input);
        if (url.endsWith("/api/shares")) {
          return new Response(JSON.stringify({ items: [withDesc, withoutDesc] }), { status: 200 });
        }
        if (url.endsWith("/api/shares/noted")) {
          return new Response(JSON.stringify(withDesc), { status: 200 });
        }
        return new Response(JSON.stringify(withoutDesc), { status: 200 });
      };

      const notedInfo: string[] = [];
      await runCli(["info", "noted"], {
        env: ENV,
        fetchImpl: fetchMock,
        stdout: (l) => notedInfo.push(l),
      });
      expect(notedInfo).toContain("Desc:      Leadership Q4 review");

      const plainInfo: string[] = [];
      await runCli(["info", "plain"], {
        env: ENV,
        fetchImpl: fetchMock,
        stdout: (l) => plainInfo.push(l),
      });
      expect(plainInfo.some((l) => l.startsWith("Desc:"))).toBe(false);

      const listLines: string[] = [];
      await runCli(["list"], {
        env: ENV,
        fetchImpl: fetchMock,
        stdout: (l) => listLines.push(l),
      });
      expect(listLines[0]).toBe(
        `noted\tactive\ttoken\t2026-06-08T00:00:00.000Z\thttps://share.example.com/noted/?token=tok-1\tLeadership Q4 review`,
      );
      expect(listLines[1]).toBe(
        `plain\tactive\ttoken\t2026-06-08T00:00:00.000Z\thttps://share.example.com/plain/?token=tok-1`,
      );
    });
  });
});
