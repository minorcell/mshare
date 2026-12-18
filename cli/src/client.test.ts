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
});
