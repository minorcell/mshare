import { describe, expect, it } from "vitest";
import { buildR2Key, deleteR2Prefix, guessContentType, serveAsset } from "./assets.ts";
import type { R2BucketLike, R2ObjectLike } from "./env.ts";
import type { ShareRecord } from "./share.ts";

/** 构造内存 R2 Bucket，支持按 pageSize 分页列举以测试游标遍历 */
function createMemoryR2(pageSize = 100): {
  bucket: R2BucketLike;
  store: Map<string, R2ObjectLike>;
} {
  const store = new Map<string, R2ObjectLike>();
  const bucket: R2BucketLike = {
    async get(key) {
      return store.get(key) ?? null;
    },
    async put(key, value, options) {
      store.set(key, {
        body: value as R2ObjectLike["body"],
        httpMetadata: options?.httpMetadata,
      });
    },
    async delete(keys) {
      const list = Array.isArray(keys) ? keys : [keys];
      for (const k of list) store.delete(k);
    },
    async list(options) {
      const prefix = options?.prefix ?? "";
      const allKeys = Array.from(store.keys())
        .filter((k) => k.startsWith(prefix) && (!options?.cursor || k > options.cursor))
        .toSorted();
      const slice = allKeys.slice(0, pageSize);
      const truncated = allKeys.length > pageSize;
      return {
        objects: slice.map((key) => ({ key })),
        truncated,
        cursor: truncated ? slice[slice.length - 1] : undefined,
      };
    },
  };
  return { bucket, store };
}

function makeRecord(overrides: Partial<ShareRecord> = {}): ShareRecord {
  return {
    slug: "demo",
    activeRev: "r_1",
    mode: "token",
    encryptedToken: "iv.ct",
    expiresAt: null,
    enabled: true,
    spa: false,
    visits: 0,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("assets", () => {
  describe("guessContentType", () => {
    it("按扩展名推断常见类型，未知或无扩展名回退 application/octet-stream", () => {
      expect(guessContentType("index.html")).toBe("text/html; charset=utf-8");
      expect(guessContentType("dir/APP.MJS")).toBe("application/javascript; charset=utf-8");
      expect(guessContentType("logo.svg")).toBe("image/svg+xml");
      expect(guessContentType("README")).toBe("application/octet-stream");
      expect(guessContentType("archive.tar.xz")).toBe("application/octet-stream");
    });
  });

  describe("buildR2Key", () => {
    it("拼接标准 releases 前缀键", () => {
      expect(buildR2Key("demo", "r_1", "assets/app.js")).toBe("releases/demo/r_1/assets/app.js");
    });
  });

  describe("serveAsset", () => {
    it("解析空路径与目录尾斜杠到 index.html，优先使用对象自带 Content-Type", async () => {
      const { bucket } = createMemoryR2();
      await bucket.put(buildR2Key("demo", "r_1", "index.html"), "<h1>root</h1>", {
        httpMetadata: { contentType: "text/html; charset=utf-8" },
      });
      await bucket.put(buildR2Key("demo", "r_1", "docs/index.html"), "<h1>docs</h1>");

      const record = makeRecord();
      const rootRes = await serveAsset(bucket, record, "");
      expect(rootRes.status).toBe(200);
      expect(rootRes.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
      expect(rootRes.headers.get("Cache-Control")).toBe("private, no-store");
      expect(await rootRes.text()).toBe("<h1>root</h1>");

      const docsRes = await serveAsset(bucket, record, "docs/");
      expect(docsRes.status).toBe(200);
      expect(docsRes.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
      expect(await docsRes.text()).toBe("<h1>docs</h1>");
    });

    it("SPA 模式下未命中静态文件时回退 index.html，公开模式不附加私有缓存头", async () => {
      const { bucket } = createMemoryR2();
      await bucket.put(buildR2Key("demo", "r_1", "index.html"), "<div id=app></div>");

      const spaRecord = makeRecord({ spa: true, mode: "public" });
      const res = await serveAsset(bucket, spaRecord, "settings/profile");
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
      expect(res.headers.get("Cache-Control")).toBeNull();
      expect(await res.text()).toBe("<div id=app></div>");
    });

    it("未命中且无法回退时返回 404", async () => {
      const { bucket } = createMemoryR2();
      const nonSpaRes = await serveAsset(bucket, makeRecord({ spa: false }), "missing.js");
      expect(nonSpaRes.status).toBe(404);
      expect(await nonSpaRes.text()).toBe("Not Found");

      const spaMissingIndex = await serveAsset(bucket, makeRecord({ spa: true }), "");
      expect(spaMissingIndex.status).toBe(404);
    });
  });

  describe("deleteR2Prefix", () => {
    it("前缀下无对象时返回 0", async () => {
      const { bucket } = createMemoryR2();
      expect(await deleteR2Prefix(bucket, "releases/empty/")).toBe(0);
    });

    it("跨多页递归删除所有匹配对象并保留其他前缀对象", async () => {
      const { bucket, store } = createMemoryR2(2);
      await bucket.put("releases/demo/r_1/a.html", "a");
      await bucket.put("releases/demo/r_1/b.js", "b");
      await bucket.put("releases/demo/r_2/c.css", "c");
      await bucket.put("releases/other/r_1/index.html", "keep");

      const deleted = await deleteR2Prefix(bucket, "releases/demo/");
      expect(deleted).toBe(3);
      expect(Array.from(store.keys())).toEqual(["releases/other/r_1/index.html"]);
    });
  });
});
