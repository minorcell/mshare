import { afterEach, describe, expect, it, vi } from "vitest";
import type { ShareAdminView } from "../../worker/src/admin.ts";
import { MshareClient } from "./client.ts";

const CFG = {
  baseUrl: "https://share.example.com",
  adminToken: "admin-secret-token",
};

const SAMPLE_VIEW: ShareAdminView = {
  slug: "demo",
  description: "",
  activeRev: "r_1",
  mode: "token",
  token: "tok123",
  shareUrl: "https://share.example.com/demo/?token=tok123",
  expiresAt: null,
  enabled: true,
  expired: false,
  spa: false,
  indexable: false,
  visits: 0,
  createdAt: "2026-06-01T00:00:00.000Z",
  updatedAt: "2026-06-01T00:00:00.000Z",
};

describe("MshareClient", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uploadFile 发送 PUT 请求并在失败时抛出带状态码的错误", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }))
      .mockResolvedValueOnce(new Response("bad request", { status: 400 }));

    const client = new MshareClient(CFG, fetchMock);
    const file = {
      relativePath: "assets/app.js",
      contentType: "application/javascript; charset=utf-8",
      content: new Uint8Array([97, 98]),
    };

    await client.uploadFile("demo", "r_1", file);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "https://share.example.com/api/shares/demo/revisions/r_1/files/assets/app.js",
      expect.objectContaining({
        method: "PUT",
        headers: {
          Authorization: "Bearer admin-secret-token",
          "Content-Type": "application/javascript; charset=utf-8",
        },
      }),
    );

    await expect(client.uploadFile("demo", "r_1", file)).rejects.toThrow(
      "Failed to upload assets/app.js (400): bad request",
    );
  });

  it("覆盖 commit / list / update / revoke / delete 以及默认全局 fetch 与错误响应", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify(SAMPLE_VIEW), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ items: [SAMPLE_VIEW] }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response(JSON.stringify(SAMPLE_VIEW), { status: 200 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ...SAMPLE_VIEW, enabled: false }), { status: 200 }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ ok: true, slug: "demo", deletedFiles: 2 }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response("unauthorized", { status: 401 }));

    vi.stubGlobal("fetch", fetchMock);
    const client = new MshareClient(CFG);

    expect(await client.commit("demo", { rev: "r_1", mode: "token" })).toEqual(SAMPLE_VIEW);
    expect(await client.list()).toEqual([SAMPLE_VIEW]);
    expect(await client.update("demo", { ttl: "14d" })).toEqual(SAMPLE_VIEW);
    expect((await client.revoke("demo")).enabled).toBe(false);
    expect(await client.delete("demo")).toEqual({ ok: true, slug: "demo", deletedFiles: 2 });
    await expect(client.list()).rejects.toThrow("Request failed (401): unauthorized");
  });

  it("get(slug) requests GET /api/shares/:slug and propagates HTTP errors", async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify(SAMPLE_VIEW), { status: 200 }))
      .mockResolvedValueOnce(new Response("not found", { status: 404 }));

    const client = new MshareClient(CFG, fetchMock);
    expect(await client.get("demo")).toEqual(SAMPLE_VIEW);
    expect(fetchMock).toHaveBeenNthCalledWith(
      1,
      "https://share.example.com/api/shares/demo",
      expect.objectContaining({
        headers: expect.objectContaining({
          Authorization: "Bearer admin-secret-token",
        }),
      }),
    );

    await expect(client.get("missing")).rejects.toThrow("Request failed (404): not found");
  });

  it("forwards description in commit and update JSON payloads", async () => {
    const viewWithDesc: ShareAdminView = { ...SAMPLE_VIEW, description: "Internal note" };
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify(viewWithDesc), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify(SAMPLE_VIEW), { status: 200 }));

    const client = new MshareClient(CFG, fetchMock);
    expect(
      await client.commit("demo", { rev: "r_1", mode: "token", description: "Internal note" }),
    ).toEqual(viewWithDesc);
    expect(await client.update("demo", { description: "" })).toEqual(SAMPLE_VIEW);

    expect(JSON.parse(fetchMock.mock.calls[0][1]?.body as string)).toMatchObject({
      rev: "r_1",
      mode: "token",
      description: "Internal note",
    });
    expect(JSON.parse(fetchMock.mock.calls[1][1]?.body as string)).toEqual({ description: "" });
  });

  it("retries uploadFile on 429 (numeric/HTTP-date/invalid Retry-After) and transient 502/503/504 with shared cooldown", async () => {
    let fakeNow = Date.parse("2026-06-01T00:00:00.000Z");
    const delays: number[] = [];
    const sleep = vi.fn(async (ms: number) => {
      delays.push(ms);
      fakeNow += ms;
    });
    const fetchMock = vi
      .fn<typeof fetch>()
      // 1) 429 with numeric Retry-After (seconds)
      .mockResolvedValueOnce(
        new Response("rate limited", { status: 429, headers: { "Retry-After": "2" } }),
      )
      // 2) 429 with HTTP-date Retry-After
      .mockResolvedValueOnce(
        new Response("rate limited", {
          status: 429,
          headers: { "Retry-After": "Mon, 01 Jun 2026 00:00:05 GMT" },
        }),
      )
      // 3) 429 with invalid Retry-After (including decimal/past numeric-like token) -> falls back to exponential backoff (1000 * 2^2 = 4000)
      .mockResolvedValueOnce(
        new Response("rate limited", { status: 429, headers: { "Retry-After": "1.5" } }),
      )
      // 4) 429 with unparseable space-containing header -> falls back to capped backoff (min(5000, 1000 * 2^3) = 5000)
      .mockResolvedValueOnce(
        new Response("rate limited", { status: 429, headers: { "Retry-After": "not a date" } }),
      )
      // 5) transient 503 -> capped backoff (5000)
      .mockResolvedValueOnce(new Response("temporarily unavailable", { status: 503 }))
      // 6) finally succeeds
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));

    const client = new MshareClient(CFG, fetchMock, {
      maxRetries: 5,
      baseRetryDelayMs: 1_000,
      maxRetryDelayMs: 5_000,
      sleep,
      now: () => fakeNow,
    });
    const file = {
      relativePath: "index.html",
      contentType: "text/html; charset=utf-8",
      content: new Uint8Array([60, 104, 49, 62]),
    };

    await client.uploadFile("demo", "r_1", file);
    expect(fetchMock).toHaveBeenCalledTimes(6);
    expect(delays).toEqual([2_000, 3_000, 4_000, 5_000, 5_000]);
  });

  it("coordinates shared 429 cooldown across concurrent uploadFile calls and retries GET on 502/504", async () => {
    let fakeNow = 1_000;
    const delays: number[] = [];
    const sleep = vi.fn(async (ms: number) => {
      delays.push(ms);
      fakeNow += ms;
    });

    let call = 0;
    const fetchMock = vi.fn<typeof fetch>(async () => {
      call++;
      if (call === 1) {
        return new Response("too many", { status: 429, headers: { "Retry-After": "1" } });
      }
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    });

    const file = {
      relativePath: "a.js",
      contentType: "application/javascript",
      content: new Uint8Array([1]),
    };

    // First call hits 429 and sets rateLimitUntilMs = 2000; before clock catches up, a second concurrent call waits too
    let firstPaused!: () => void;
    const firstPausedPromise = new Promise<void>((resolve) => {
      firstPaused = resolve;
    });
    let releaseFirstSleep!: () => void;
    const firstSleepGate = new Promise<void>((resolve) => {
      releaseFirstSleep = resolve;
    });
    let sleepCount = 0;
    const coordinatedSleep = vi.fn(async (ms: number) => {
      sleepCount++;
      delays.push(ms);
      if (sleepCount === 1) {
        firstPaused();
        await firstSleepGate;
      }
      fakeNow += ms;
    });

    const coordinatedClient = new MshareClient(CFG, fetchMock, {
      maxRetries: 2,
      baseRetryDelayMs: 500,
      maxRetryDelayMs: 5_000,
      sleep: coordinatedSleep,
      now: () => fakeNow,
    });

    const p1 = coordinatedClient.uploadFile("demo", "r_1", file);
    await firstPausedPromise;
    const p2 = coordinatedClient.uploadFile("demo", "r_1", file);
    releaseFirstSleep();
    await Promise.all([p1, p2]);
    expect(delays).toEqual([1_000, 1_000]);

    // Also test GET retry on 502 and 504 + defaultSleep + non-retryable POST 503 + exhausted 429
    const jsonFetch = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("bad gateway", { status: 502 }))
      .mockResolvedValueOnce(new Response("gateway timeout", { status: 504 }))
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ items: [SAMPLE_VIEW] }), { status: 200 }),
      )
      .mockResolvedValueOnce(new Response("service unavailable", { status: 503 }))
      .mockResolvedValueOnce(new Response("still throttled", { status: 429 }))
      .mockResolvedValueOnce(new Response("still throttled", { status: 429 }));

    const defaultSleepClient = new MshareClient(CFG, jsonFetch, {
      maxRetries: 2,
      baseRetryDelayMs: 1,
      maxRetryDelayMs: 2,
    });
    expect(await defaultSleepClient.list()).toEqual([SAMPLE_VIEW]);
    // POST should NOT retry on 503
    await expect(defaultSleepClient.revoke("demo")).rejects.toThrow(
      "Request failed (503): service unavailable",
    );
    // Exhausted 429 retries should throw
    const limitedClient = new MshareClient(CFG, jsonFetch, {
      maxRetries: 1,
      baseRetryDelayMs: 1,
      maxRetryDelayMs: 2,
      sleep,
    });
    await expect(limitedClient.uploadFile("demo", "r_1", file)).rejects.toThrow(
      "Failed to upload a.js (429): still throttled",
    );
  });
});
