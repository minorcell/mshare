import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  defaultConfigPath,
  loadConfig,
  loadConfigWithSource,
  removeConfig,
  saveConfig,
} from "./config.ts";

describe("cli config", () => {
  const tempDirs: string[] = [];

  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "mshare-cfg-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("defaultConfigPath 支持自定义与默认 home 目录", () => {
    expect(defaultConfigPath("/tmp/fake-home")).toBe("/tmp/fake-home/.config/mshare/config.json");
    expect(defaultConfigPath()).toMatch(/\.config\/mshare\/config\.json$/);
  });

  it("saveConfig 规范化尾部斜杠并以 0600 权限写入，loadConfig 正确读取", () => {
    const dir = makeTempDir();
    const cfgPath = join(dir, "nested", "config.json");

    saveConfig({ baseUrl: "https://share.example.com///", adminToken: "tok-1" }, cfgPath);
    const mode = statSync(cfgPath).mode & 0o777;
    expect(mode).toBe(0o600);

    expect(loadConfig(cfgPath, {})).toEqual({
      baseUrl: "https://share.example.com",
      adminToken: "tok-1",
    });
  });

  it("环境变量优先于配置文件，配置文件缺失时仅靠环境变量也能加载", () => {
    const dir = makeTempDir();
    const cfgPath = join(dir, "config.json");
    saveConfig({ baseUrl: "https://file.example.com", adminToken: "file-tok" }, cfgPath);

    expect(
      loadConfig(cfgPath, {
        MSHARE_URL: "https://env.example.com/",
        MSHARE_ADMIN_TOKEN: "env-tok",
      }),
    ).toEqual({
      baseUrl: "https://env.example.com",
      adminToken: "env-tok",
    });

    // 配置文件不存在时回退环境变量
    expect(
      loadConfig(join(dir, "non-existent.json"), {
        MSHARE_URL: "https://only-env.example.com",
        MSHARE_ADMIN_TOKEN: "only-env-tok",
      }),
    ).toEqual({
      baseUrl: "https://only-env.example.com",
      adminToken: "only-env-tok",
    });
  });

  it("缺少 baseUrl 或 adminToken 时抛出提示错误", () => {
    const dir = makeTempDir();
    const missing = join(dir, "missing.json");

    expect(() => loadConfig(missing, {})).toThrow("Missing gateway config");
    expect(() => loadConfig(missing, { MSHARE_URL: "https://a.example.com" })).toThrow(
      "Missing gateway config",
    );
    expect(() => loadConfig(missing, { MSHARE_ADMIN_TOKEN: "tok" })).toThrow(
      "Missing gateway config",
    );
  });

  it("省略可选参数时使用默认路径与 process.env", () => {
    const fakeHome = makeTempDir();
    const origHome = process.env.HOME;
    const origUrl = process.env.MSHARE_URL;
    const origToken = process.env.MSHARE_ADMIN_TOKEN;
    try {
      process.env.HOME = fakeHome;
      delete process.env.MSHARE_URL;
      delete process.env.MSHARE_ADMIN_TOKEN;

      saveConfig({ baseUrl: "https://default.example.com/", adminToken: "def-tok" });
      expect(loadConfig()).toEqual({
        baseUrl: "https://default.example.com",
        adminToken: "def-tok",
      });
    } finally {
      process.env.HOME = origHome;
      if (origUrl !== undefined) process.env.MSHARE_URL = origUrl;
      if (origToken !== undefined) process.env.MSHARE_ADMIN_TOKEN = origToken;
    }
  });

  it("loadConfigWithSource 区分 file / env / mixed 来源，removeConfig 正确删除与幂等返回", () => {
    const dir = makeTempDir();
    const cfgPath = join(dir, "config.json");

    expect(removeConfig(cfgPath)).toBe(false);

    saveConfig({ baseUrl: "https://file.example.com", adminToken: "file-tok" }, cfgPath);
    expect(loadConfigWithSource(cfgPath, {}).source).toBe("file");
    expect(loadConfigWithSource(cfgPath, { MSHARE_URL: "https://env.example.com" }).source).toBe(
      "mixed",
    );
    expect(
      loadConfigWithSource(cfgPath, {
        MSHARE_URL: "https://env.example.com",
        MSHARE_ADMIN_TOKEN: "env-tok",
      }).source,
    ).toBe("env");

    expect(removeConfig(cfgPath)).toBe(true);
    expect(removeConfig(cfgPath)).toBe(false);
  });
});
