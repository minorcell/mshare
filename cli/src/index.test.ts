import { afterEach, describe, expect, it, vi } from "vitest";
import { main } from "./index.ts";

describe("cli index", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("命令执行成功时返回退出码 0", async () => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    const code = await main(["help"]);
    expect(code).toBe(0);
  });

  it("命令执行失败时写入 stderr 并返回退出码 1", async () => {
    const errors: string[] = [];
    const code = await main(["login"], (msg) => errors.push(msg));
    expect(code).toBe(1);
    expect(errors[0]).toContain("Usage: mshare login");
  });

  it("省略参数时默认读取 process.argv 并通过 console.error 输出错误", async () => {
    const origArgv = process.argv;
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      process.argv = ["node", "mshare", "login"];
      const code = await main();
      expect(code).toBe(1);
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining("Usage: mshare login"));
    } finally {
      process.argv = origArgv;
    }
  });
});
