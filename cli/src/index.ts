#!/usr/bin/env node
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { runCli } from "./commands.ts";

/** CLI 进程入口包装，便于单元测试校验退出码与错误输出 */
export async function main(
  argv = process.argv.slice(2),
  stderr: (msg: string) => void = (msg) => console.error(msg),
): Promise<number> {
  try {
    await runCli(argv);
    return 0;
  } catch (err) {
    stderr((err as Error).message);
    return 1;
  }
}

/* v8 ignore start */
const entryArg = process.argv[1];
const isDirectRun =
  Boolean(entryArg) &&
  (import.meta.url === pathToFileURL(entryArg).href ||
    import.meta.url === pathToFileURL(realpathSync(entryArg)).href);
if (isDirectRun) {
  main().then((code) => {
    process.exitCode = code;
  });
}
/* v8 ignore stop */
