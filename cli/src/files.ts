import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { guessContentType } from "../../worker/src/mime.ts";

/** 待上传的单个静态文件描述符 */
export interface LocalAssetFile {
  relativePath: string;
  contentType: string;
  content: Uint8Array;
}

const IGNORED_NAMES = new Set([
  ".DS_Store",
  ".git",
  "node_modules",
  ".dev.vars",
  ".npmrc",
  "wrangler.jsonc",
  "wrangler.toml",
]);

function shouldIgnoreName(name: string): boolean {
  return IGNORED_NAMES.has(name) || name === ".env" || name.startsWith(".env.");
}

/**
 * 收集待上传文件：
 * - 传入单个文件（如 architecture.html）：自动映射为 index.html
 * - 传入目录：递归扫描全部非忽略文件，相对路径统一转为 POSIX 斜杠
 */
export function collectFiles(targetPath: string): LocalAssetFile[] {
  const st = statSync(targetPath);
  if (st.isFile()) {
    return [
      {
        relativePath: "index.html",
        contentType: guessContentType(targetPath),
        content: readFileSync(targetPath),
      },
    ];
  }

  const out: LocalAssetFile[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (shouldIgnoreName(entry.name)) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const rel = relative(targetPath, full).split("\\").join("/");
        out.push({
          relativePath: rel,
          contentType: guessContentType(rel),
          content: readFileSync(full),
        });
      }
    }
  };
  walk(targetPath);
  out.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  return out;
}
