import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { collectFiles } from "./files.ts";

describe("cli files", () => {
  const tempDirs: string[] = [];

  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "mshare-files-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("传入单个文件时映射为 index.html 并保留原文件 Content-Type 与内容", () => {
    const dir = makeTempDir();
    const single = join(dir, "architecture.html");
    writeFileSync(single, "<h1>arch</h1>");

    const files = collectFiles(single);
    expect(files).toHaveLength(1);
    expect(files[0].relativePath).toBe("index.html");
    expect(files[0].contentType).toBe("text/html; charset=utf-8");
    expect(Buffer.from(files[0].content).toString("utf-8")).toBe("<h1>arch</h1>");
  });

  it("递归收集目录文件、排序并忽略 .DS_Store / .git / node_modules 与符号链接", () => {
    const dir = makeTempDir();
    mkdirSync(join(dir, "assets"), { recursive: true });
    mkdirSync(join(dir, ".git"), { recursive: true });
    mkdirSync(join(dir, "node_modules", "pkg"), { recursive: true });

    writeFileSync(join(dir, "index.html"), "<html></html>");
    writeFileSync(join(dir, "assets", "app.js"), "console.log(1);");
    writeFileSync(join(dir, ".DS_Store"), "junk");
    writeFileSync(join(dir, ".git", "HEAD"), "ref: refs/heads/main");
    writeFileSync(join(dir, "node_modules", "pkg", "index.js"), "ignored");
    // 构造符号链接，验证非普通文件与目录项被跳过
    symlinkSync(join(dir, "index.html"), join(dir, "link.html"));

    const files = collectFiles(dir);
    expect(files.map((f) => f.relativePath)).toEqual(["assets/app.js", "index.html"]);
    expect(files[0].contentType).toBe("application/javascript; charset=utf-8");
    expect(files[1].contentType).toBe("text/html; charset=utf-8");
  });

  it("空目录返回空数组", () => {
    const dir = makeTempDir();
    expect(collectFiles(dir)).toEqual([]);
  });

  it("excludes sensitive env, npm, and wrangler config files at root and in subdirectories", () => {
    const dir = makeTempDir();
    mkdirSync(join(dir, "nested"), { recursive: true });

    // Allowed files
    writeFileSync(join(dir, "index.html"), "<h1>ok</h1>");
    writeFileSync(join(dir, "nested", "env.js"), "export const x = 1;");

    // Sensitive files that must never be uploaded
    const secretFiles = [
      ".env",
      ".env.local",
      ".env.production",
      ".dev.vars",
      ".npmrc",
      "wrangler.jsonc",
      "wrangler.toml",
    ];
    for (const name of secretFiles) {
      writeFileSync(join(dir, name), "SECRET=do-not-upload");
      writeFileSync(join(dir, "nested", name), "SECRET=do-not-upload");
    }

    const files = collectFiles(dir);
    expect(files.map((f) => f.relativePath)).toEqual(["index.html", "nested/env.js"]);
  });
});
