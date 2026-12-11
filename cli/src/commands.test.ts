import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShareAdminView } from "../../worker/src/admin.ts";
import { parseCliArgs, runCli } from "./commands.ts";
import { loadConfig } from "./config.ts";

const ENV = {
  MSHARE_URL: "https://share.example.com",
  MSHARE_ADMIN_TOKEN: "admin-tok",
};

function makeView(overrides: Partial<ShareAdminView> = {}): ShareAdminView {
  return {
    slug: "demo",
    activeRev: "r_1",
    mode: "token",
    token: "tok-1",
    shareUrl: "https://share.example.com/demo/?token=tok-1",
    expiresAt: "2026-06-08T00:00:00.000Z",
    enabled: true,
    expired: false,
    spa: false,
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

  describe("help 与未知命令", () => {
    it("help / --help / -h 输出用法，默认使用 console.log", async () => {
      const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
      await runCli(["help"]);
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining("用法: mshare"));

      const lines: string[] = [];
      await runCli(["--help"], { stdout: (l) => lines.push(l) });
      await runCli(["-h"], { stdout: (l) => lines.push(l) });
      expect(lines).toHaveLength(2);
    });

    it("未知命令抛出错误", async () => {
      await expect(runCli(["unknown"], { env: ENV, stdout: () => {} })).rejects.toThrow(
        "未知命令: unknown",
      );
    });
  });

  describe("login", () => {
    it("支持 flag 与位置参数保存配置，缺少参数或传布尔 flag 时报错", async () => {
      const dir = makeTempDir();
      const cfgPath = join(dir, "config.json");
      const lines: string[] = [];

      await runCli(["login", "--url", "https://a.example.com/", "--token", "tok-a"], {
        configPath: cfgPath,
        stdout: (l) => lines.push(l),
      });
      expect(loadConfig(cfgPath, {})).toEqual({
        baseUrl: "https://a.example.com",
        adminToken: "tok-a",
      });
      expect(lines[0]).toBe("已保存网关配置: https://a.example.com");

      // 位置参数形式
      await runCli(["login", "https://b.example.com", "tok-b"], {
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
      ).rejects.toThrow("用法: mshare login");
    });
  });

  describe("deploy", () => {
    it("校验必填参数与非空目录", async () => {
      const emptyDir = makeTempDir();
      await expect(runCli(["deploy"], { env: ENV, stdout: () => {} })).rejects.toThrow(
        "用法: mshare deploy",
      );
      await expect(
        runCli(["deploy", emptyDir, "--slug", "demo"], { env: ENV, stdout: () => {} }),
      ).rejects.toThrow("目录下没有可上传的静态文件");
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
      expect(lines).toContain("发布成功 (2 个文件)");
      expect(lines).toContain("Expires: never");
    });

    it("支持自定义 revGenerator 与显式 --mode / --ttl / --token / --rotate-token", async () => {
      const dir = makeTempDir();
      const html = join(dir, "page.html");
      writeFileSync(html, "<p>ok</p>");

      let commitPayload: Record<string, unknown> | undefined;
      const fetchMock: typeof fetch = async (input, init) => {
        if (String(input).endsWith("/commit")) {
          commitPayload = JSON.parse(init?.body as string);
          return new Response(JSON.stringify(makeView({ mode: "password" })), { status: 200 });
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
      expect(lines).toContain("Expires: 2026-06-08T00:00:00.000Z");
    });
  });

  describe("list / update / revoke / delete", () => {
    it("list 处理空列表以及 active / expired / disabled 状态展示", async () => {
      const emptyLines: string[] = [];
      await runCli(["list"], {
        env: ENV,
        fetchImpl: async () => new Response(JSON.stringify({ items: [] }), { status: 200 }),
        stdout: (l) => emptyLines.push(l),
      });
      expect(emptyLines).toEqual(["暂无分享项"]);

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
      const lines: string[] = [];
      await runCli(["list"], {
        env: ENV,
        fetchImpl: async () => new Response(JSON.stringify({ items }), { status: 200 }),
        stdout: (l) => lines.push(l),
      });
      expect(lines[0]).toContain("a\tactive\ttoken\tnever\t");
      expect(lines[1]).toContain("b\texpired\ttoken\t2026-01-01T00:00:00.000Z\t");
      expect(lines[2]).toContain("c\tdisabled\t");
    });

    it("update 校验必填 slug 并传递完整与部分选项", async () => {
      await expect(runCli(["update"], { env: ENV, stdout: () => {} })).rejects.toThrow(
        "用法: mshare update",
      );

      const bodies: Array<Record<string, unknown>> = [];
      const fetchMock: typeof fetch = async (_input, init) => {
        bodies.push(JSON.parse(init?.body as string));
        const expiresAt = bodies.length === 1 ? null : "2026-06-15T00:00:00.000Z";
        return new Response(JSON.stringify(makeView({ expiresAt })), { status: 200 });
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
      expect(lines[1]).toContain("(expires: 2026-06-15T00:00:00.000Z)");
    });

    it("revoke 与 delete 校验必填 slug 并输出操作结果", async () => {
      await expect(runCli(["revoke"], { env: ENV, stdout: () => {} })).rejects.toThrow(
        "用法: mshare revoke <slug>",
      );
      await expect(runCli(["delete"], { env: ENV, stdout: () => {} })).rejects.toThrow(
        "用法: mshare delete <slug>",
      );

      const lines: string[] = [];
      await runCli(["revoke", "demo"], {
        env: ENV,
        fetchImpl: async () =>
          new Response(JSON.stringify(makeView({ enabled: false })), { status: 200 }),
        stdout: (l) => lines.push(l),
      });
      expect(lines[0]).toBe("已下线 demo");

      await runCli(["delete", "demo"], {
        env: ENV,
        fetchImpl: async () =>
          new Response(JSON.stringify({ ok: true, slug: "demo", deletedFiles: 5 }), {
            status: 200,
          }),
        stdout: (l) => lines.push(l),
      });
      expect(lines[1]).toBe("已删除 demo（清理 5 个静态文件）");
    });
  });
});
