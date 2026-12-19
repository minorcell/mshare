import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  checkForUpdates,
  defaultUpdateCachePath,
  formatUpdateHints,
  isUpdateCheckSuppressed,
  NPM_LATEST_URL,
  RELEASES_LATEST_URL,
  UPDATE_CHECK_TTL_MS,
} from "./update-check.ts";

describe("cli update-check", () => {
  const tempDirs: string[] = [];

  function makeTempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), "mshare-upd-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it("detects suppression via MSHARE_NO_UPDATE_CHECK and CI env vars", () => {
    expect(isUpdateCheckSuppressed({})).toBe(false);
    expect(isUpdateCheckSuppressed({ MSHARE_NO_UPDATE_CHECK: "1" })).toBe(true);
    expect(isUpdateCheckSuppressed({ MSHARE_NO_UPDATE_CHECK: " true " })).toBe(true);
    expect(isUpdateCheckSuppressed({ MSHARE_NO_UPDATE_CHECK: "0" })).toBe(false);
    expect(isUpdateCheckSuppressed({ CI: "true" })).toBe(true);
    expect(isUpdateCheckSuppressed({ CI: "1" })).toBe(true);
    expect(isUpdateCheckSuppressed({ CI: "false" })).toBe(false);
    expect(typeof isUpdateCheckSuppressed()).toBe("boolean");
  });

  it("places update-check.json alongside config.json", () => {
    expect(defaultUpdateCachePath("/tmp/custom/config.json")).toBe("/tmp/custom/update-check.json");
    expect(defaultUpdateCachePath()).toMatch(/\.config[/\\]mshare[/\\]update-check\.json$/);
  });

  it("skips network completely when suppressed", async () => {
    const fetchSpy = vi.fn();
    const res = await checkForUpdates({
      currentCliVersion: "0.3.7",
      workerVersion: "0.3.7",
      cachePath: join(makeTempDir(), "update-check.json"),
      env: { MSHARE_NO_UPDATE_CHECK: "1" },
      fetchImpl: fetchSpy as unknown as typeof fetch,
    });
    expect(res).toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("uses fresh 24h cache without hitting network and refreshes expired/corrupt cache", async () => {
    const dir = makeTempDir();
    const cachePath = join(dir, "update-check.json");
    const now = 1_700_000_000_000;

    // 1. Fresh cache hit
    writeFileSync(
      cachePath,
      JSON.stringify({ checkedAt: now - 1000, latestVersion: "v0.4.0" }),
      "utf-8",
    );
    const fetchSpy = vi.fn();
    const cachedRes = await checkForUpdates({
      currentCliVersion: "0.3.7",
      workerVersion: "0.3.6",
      cachePath,
      env: {},
      fetchImpl: fetchSpy as unknown as typeof fetch,
      nowMs: now,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(cachedRes).toEqual({
      latestVersion: "0.4.0",
      cliOutdated: true,
      workerOutdated: true,
    });

    // 2. Expired cache triggers npm fetch and persists new cache
    writeFileSync(
      cachePath,
      JSON.stringify({ checkedAt: now - UPDATE_CHECK_TTL_MS - 1, latestVersion: "0.3.7" }),
      "utf-8",
    );
    const npmFetch = vi.fn(async (url: string | URL | Request) => {
      expect(String(url)).toBe(NPM_LATEST_URL);
      return new Response(JSON.stringify({ version: "0.4.1" }), { status: 200 });
    });
    const freshRes = await checkForUpdates({
      currentCliVersion: "0.4.1",
      workerVersion: "0.3.7",
      cachePath,
      env: {},
      fetchImpl: npmFetch as unknown as typeof fetch,
      nowMs: now,
    });
    expect(npmFetch).toHaveBeenCalledTimes(1);
    expect(freshRes).toEqual({
      latestVersion: "0.4.1",
      cliOutdated: false,
      workerOutdated: true,
    });
    const saved = JSON.parse(readFileSync(cachePath, "utf-8")) as {
      checkedAt: number;
      latestVersion: string;
    };
    expect(saved).toEqual({ checkedAt: now, latestVersion: "0.4.1" });

    // 3. Corrupt cache falls back to fetch cleanly
    writeFileSync(cachePath, "{not-json", "utf-8");
    const corruptRes = await checkForUpdates({
      currentCliVersion: "0.4.1",
      cachePath,
      env: {},
      fetchImpl: npmFetch as unknown as typeof fetch,
      nowMs: now,
    });
    expect(corruptRes?.latestVersion).toBe("0.4.1");
  });

  it("returns null gracefully on non-OK HTTP, invalid npm payload, network failure, timeout, and read-only cache", async () => {
    const dir = makeTempDir();
    const cachePath = join(dir, "update-check.json");

    expect(
      await checkForUpdates({
        currentCliVersion: "0.3.7",
        cachePath,
        env: {},
        fetchImpl: async () => new Response("rate limited", { status: 503 }),
      }),
    ).toBeNull();

    expect(
      await checkForUpdates({
        currentCliVersion: "0.3.7",
        cachePath,
        env: {},
        fetchImpl: async () => new Response(JSON.stringify({}), { status: 200 }),
      }),
    ).toBeNull();

    expect(
      await checkForUpdates({
        currentCliVersion: "0.3.7",
        cachePath,
        env: {},
        fetchImpl: async () =>
          new Response(JSON.stringify({ version: "invalid" }), { status: 200 }),
      }),
    ).toBeNull();

    expect(
      await checkForUpdates({
        currentCliVersion: "0.3.7",
        cachePath,
        env: {},
        fetchImpl: async () => {
          throw new Error("offline");
        },
      }),
    ).toBeNull();

    // Abort timeout path
    expect(
      await checkForUpdates({
        currentCliVersion: "0.3.7",
        cachePath,
        env: {},
        timeoutMs: 10,
        fetchImpl: (_url, init) =>
          new Promise((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
          }),
      }),
    ).toBeNull();

    // Unwritable cache path (directory exists at target file path) must not throw
    const badCachePath = join(dir, "existing-dir");
    mkdirSync(badCachePath, { recursive: true });
    const res = await checkForUpdates({
      currentCliVersion: "0.3.7",
      cachePath: badCachePath,
      env: {},
      fetchImpl: async () => new Response(JSON.stringify({ version: "0.4.0" }), { status: 200 }),
    });
    expect(res?.cliOutdated).toBe(true);
  });

  it("uses default env, cache path, and global fetch when optional parameters are omitted", async () => {
    const dir = makeTempDir();
    const cachePath = join(dir, "update-check.json");
    const origEnv = process.env.MSHARE_NO_UPDATE_CHECK;
    const origCi = process.env.CI;
    delete process.env.MSHARE_NO_UPDATE_CHECK;
    delete process.env.CI;
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ version: "0.4.2" }), { status: 200 }));
    try {
      const res = await checkForUpdates({ currentCliVersion: "0.3.7", cachePath });
      expect(res?.latestVersion).toBe("0.4.2");
      expect(fetchSpy).toHaveBeenCalledTimes(1);

      // Verify default cachePath branch when suppressed
      process.env.MSHARE_NO_UPDATE_CHECK = "1";
      expect(await checkForUpdates({ currentCliVersion: "0.3.7" })).toBeNull();

      // Verify default cachePath branch without writing to real $HOME (expired timestamp + 503 skips write)
      delete process.env.MSHARE_NO_UPDATE_CHECK;
      fetchSpy.mockResolvedValueOnce(new Response("unavailable", { status: 503 }));
      expect(
        await checkForUpdates({ currentCliVersion: "0.3.7", nowMs: Number.MAX_SAFE_INTEGER }),
      ).toBeNull();
    } finally {
      if (origEnv === undefined) delete process.env.MSHARE_NO_UPDATE_CHECK;
      else process.env.MSHARE_NO_UPDATE_CHECK = origEnv;
      if (origCi === undefined) delete process.env.CI;
      else process.env.CI = origCi;
    }
  });

  it("formats CLI and Worker hints cleanly", () => {
    expect(formatUpdateHints(null, "0.3.7", "0.3.7")).toEqual([]);
    expect(
      formatUpdateHints(
        { latestVersion: "0.3.7", cliOutdated: false, workerOutdated: false },
        "0.3.7",
        "0.3.7",
      ),
    ).toEqual([]);
    expect(
      formatUpdateHints(
        { latestVersion: "0.4.0", cliOutdated: true, workerOutdated: true },
        "0.3.7",
        "0.3.6",
      ),
    ).toEqual([
      "Update available for mshare CLI: v0.3.7 -> v0.4.0 (run: npm install -g @minorcell/mshare@latest)",
      `Update available for mshare Worker: v0.3.6 -> v0.4.0 (see: ${RELEASES_LATEST_URL})`,
    ]);
  });
});
