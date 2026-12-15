import { describe, expect, it } from "vitest";
import {
  buildPublicCacheControl,
  buildR2Key,
  deleteR2Prefix,
  guessContentType,
  serveAsset,
} from "./assets.ts";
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

  describe("buildPublicCacheControl", () => {
    it("HTML 响应始终返回 public, max-age=0, must-revalidate（即使文件名包含哈希）", () => {
      expect(buildPublicCacheControl("index.html", "text/html; charset=utf-8")).toBe(
        "public, max-age=0, must-revalidate",
      );
      expect(buildPublicCacheControl("docs/index.html", "text/html")).toBe(
        "public, max-age=0, must-revalidate",
      );
      expect(buildPublicCacheControl("page.a1b2c3d4.html", "text/html; charset=utf-8")).toBe(
        "public, max-age=0, must-revalidate",
      );
    });

    it("带 8+ 位十六进制内容哈希的静态资源返回 1 年不可变缓存", () => {
      expect(
        buildPublicCacheControl("assets/app.a1b2c3d4.js", "application/javascript; charset=utf-8"),
      ).toBe("public, max-age=31536000, immutable");
      expect(
        buildPublicCacheControl("styles-0123456789abcdef.css", "text/css; charset=utf-8"),
      ).toBe("public, max-age=31536000, immutable");
      expect(buildPublicCacheControl("chunk.ABCDEF12.mjs", "application/javascript")).toBe(
        "public, max-age=31536000, immutable",
      );
      expect(buildPublicCacheControl("fonts/inter-deadbeef.woff2", "font/woff2")).toBe(
        "public, max-age=31536000, immutable",
      );
    });

    it("非哈希静态资源返回 5 分钟短缓存", () => {
      expect(buildPublicCacheControl("app.js", "application/javascript; charset=utf-8")).toBe(
        "public, max-age=300",
      );
      expect(buildPublicCacheControl("logo.png", "image/png")).toBe("public, max-age=300");
      expect(buildPublicCacheControl("v1.2.js", "application/javascript; charset=utf-8")).toBe(
        "public, max-age=300",
      );
      // 少于 8 位十六进制或非十六进制字符不应误判为不可变哈希资源
      expect(buildPublicCacheControl("app.1234567.js", "application/javascript")).toBe(
        "public, max-age=300",
      );
      expect(buildPublicCacheControl("app.zzzzzzzz.js", "application/javascript")).toBe(
        "public, max-age=300",
      );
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

    it("SPA 模式下未命中静态文件时回退 index.html，公开模式按 HTML 返回 must-revalidate", async () => {
      const { bucket } = createMemoryR2();
      await bucket.put(buildR2Key("demo", "r_1", "index.html"), "<div id=app></div>");

      const spaRecord = makeRecord({ spa: true, mode: "public" });
      const res = await serveAsset(bucket, spaRecord, "settings/profile");
      expect(res.status).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("text/html; charset=utf-8");
      expect(res.headers.get("Cache-Control")).toBe("public, max-age=0, must-revalidate");
      expect(await res.text()).toBe("<div id=app></div>");
    });

    it("public 模式按资源类型下发分层 Cache-Control（HTML / 哈希资源 / 非哈希资源）", async () => {
      const { bucket } = createMemoryR2();
      await bucket.put(buildR2Key("demo", "r_1", "index.html"), "<h1>pub</h1>");
      await bucket.put(buildR2Key("demo", "r_1", "assets/app.a1b2c3d4.js"), "console.log(1)");
      await bucket.put(buildR2Key("demo", "r_1", "styles-0123456789abcdef.css"), "body{}");
      await bucket.put(buildR2Key("demo", "r_1", "app.js"), "console.log(2)");
      await bucket.put(buildR2Key("demo", "r_1", "logo.png"), "png");
      await bucket.put(buildR2Key("demo", "r_1", "v1.2.js"), "console.log(3)");

      const pubRecord = makeRecord({ mode: "public", spa: true });

      const rootRes = await serveAsset(bucket, pubRecord, "");
      expect(rootRes.headers.get("Cache-Control")).toBe("public, max-age=0, must-revalidate");

      const indexRes = await serveAsset(bucket, pubRecord, "index.html");
      expect(indexRes.headers.get("Cache-Control")).toBe("public, max-age=0, must-revalidate");

      const spaFallbackRes = await serveAsset(bucket, pubRecord, "nested/route");
      expect(spaFallbackRes.headers.get("Cache-Control")).toBe(
        "public, max-age=0, must-revalidate",
      );

      const hashedJs = await serveAsset(bucket, pubRecord, "assets/app.a1b2c3d4.js");
      expect(hashedJs.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");

      const hashedCss = await serveAsset(bucket, pubRecord, "styles-0123456789abcdef.css");
      expect(hashedCss.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");

      const plainJs = await serveAsset(bucket, pubRecord, "app.js");
      expect(plainJs.headers.get("Cache-Control")).toBe("public, max-age=300");

      const logoPng = await serveAsset(bucket, pubRecord, "logo.png");
      expect(logoPng.headers.get("Cache-Control")).toBe("public, max-age=300");

      const versionedJs = await serveAsset(bucket, pubRecord, "v1.2.js");
      expect(versionedJs.headers.get("Cache-Control")).toBe("public, max-age=300");

      // public 模式的 404 不附加长缓存头
      const notFound = await serveAsset(
        bucket,
        makeRecord({ mode: "public", spa: false }),
        "missing.a1b2c3d4.js",
      );
      expect(notFound.status).toBe(404);
      expect(notFound.headers.get("Cache-Control")).toBeNull();
    });

    it("受保护模式（token / password）下 HTML 与内容哈希资源均严格返回 Cache-Control: private, no-store", async () => {
      const { bucket } = createMemoryR2();
      await bucket.put(buildR2Key("demo", "r_1", "index.html"), "<h1>secret</h1>");
      await bucket.put(buildR2Key("demo", "r_1", "assets/app.a1b2c3d4.js"), "secret()");
      await bucket.put(buildR2Key("demo", "r_1", "styles-0123456789abcdef.css"), ".s{}");

      for (const mode of ["token", "password"] as const) {
        const record = makeRecord({ mode, spa: true });

        for (const subPath of [
          "",
          "index.html",
          "spa/route",
          "assets/app.a1b2c3d4.js",
          "styles-0123456789abcdef.css",
        ]) {
          // eslint-disable-next-line no-await-in-loop -- 顺序校验受保护响应头
          const res = await serveAsset(bucket, record, subPath);
          expect(res.status).toBe(200);
          expect(res.headers.get("Cache-Control")).toBe("private, no-store");
          expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
          expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
        }
      }
    });

    it("未命中且无法回退时返回 404", async () => {
      const { bucket } = createMemoryR2();
      const nonSpaRes = await serveAsset(bucket, makeRecord({ spa: false }), "missing.js");
      expect(nonSpaRes.status).toBe(404);
      expect(await nonSpaRes.text()).toBe("Not Found");

      const spaMissingIndex = await serveAsset(bucket, makeRecord({ spa: true }), "");
      expect(spaMissingIndex.status).toBe(404);
    });

    it("omits X-Robots-Tag and relaxes Referrer-Policy on 200 OK for indexable public shares while preserving tiered Cache-Control", async () => {
      const { bucket } = createMemoryR2();
      await bucket.put(buildR2Key("demo", "r_1", "index.html"), "<h1>indexable</h1>");
      await bucket.put(buildR2Key("demo", "r_1", "assets/app.a1b2c3d4.js"), "console.log(1)");
      await bucket.put(buildR2Key("demo", "r_1", "logo.png"), "png");

      const indexableRecord = makeRecord({ mode: "public", indexable: true });

      const htmlRes = await serveAsset(bucket, indexableRecord, "");
      expect(htmlRes.status).toBe(200);
      expect(htmlRes.headers.get("X-Robots-Tag")).toBeNull();
      expect(htmlRes.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
      expect(htmlRes.headers.get("Cache-Control")).toBe("public, max-age=0, must-revalidate");
      expect(htmlRes.headers.get("X-Content-Type-Options")).toBe("nosniff");
      expect(htmlRes.headers.get("Strict-Transport-Security")).toBe(
        "max-age=31536000; includeSubDomains",
      );

      const hashedRes = await serveAsset(bucket, indexableRecord, "assets/app.a1b2c3d4.js");
      expect(hashedRes.status).toBe(200);
      expect(hashedRes.headers.get("X-Robots-Tag")).toBeNull();
      expect(hashedRes.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
      expect(hashedRes.headers.get("Cache-Control")).toBe("public, max-age=31536000, immutable");

      const staticRes = await serveAsset(bucket, indexableRecord, "logo.png");
      expect(staticRes.status).toBe(200);
      expect(staticRes.headers.get("X-Robots-Tag")).toBeNull();
      expect(staticRes.headers.get("Referrer-Policy")).toBe("strict-origin-when-cross-origin");
      expect(staticRes.headers.get("Cache-Control")).toBe("public, max-age=300");
    });

    it("keeps X-Robots-Tag: noindex, nofollow and Referrer-Policy: no-referrer on non-indexable public shares", async () => {
      const { bucket } = createMemoryR2();
      await bucket.put(buildR2Key("demo", "r_1", "index.html"), "<h1>private-by-default</h1>");

      for (const indexable of [false, undefined] as const) {
        // eslint-disable-next-line no-await-in-loop -- Verify both explicit false and legacy undefined
        const res = await serveAsset(bucket, makeRecord({ mode: "public", indexable }), "");
        expect(res.status).toBe(200);
        expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
        expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
        expect(res.headers.get("Cache-Control")).toBe("public, max-age=0, must-revalidate");
      }
    });

    it("still sends X-Robots-Tag: noindex, nofollow and Referrer-Policy: no-referrer on 404 for indexable public shares", async () => {
      const { bucket } = createMemoryR2();
      const res = await serveAsset(
        bucket,
        makeRecord({ mode: "public", indexable: true, spa: false }),
        "missing.html",
      );
      expect(res.status).toBe(404);
      expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
      expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
      expect(res.headers.get("Cache-Control")).toBeNull();
    });

    it("forces noindex, nofollow and private, no-store if a non-public KV record is tampered with indexable: true", async () => {
      const { bucket } = createMemoryR2();
      await bucket.put(buildR2Key("demo", "r_1", "index.html"), "<h1>secret</h1>");

      for (const mode of ["token", "password"] as const) {
        // eslint-disable-next-line no-await-in-loop -- Verify both protected modes defend in depth
        const res = await serveAsset(bucket, makeRecord({ mode, indexable: true }), "");
        expect(res.status).toBe(200);
        expect(res.headers.get("X-Robots-Tag")).toBe("noindex, nofollow");
        expect(res.headers.get("Referrer-Policy")).toBe("no-referrer");
        expect(res.headers.get("Cache-Control")).toBe("private, no-store");
      }
    });

    it("emits ETag and returns 304 Not Modified on matching If-None-Match (exact, weak, wildcard, comma-separated)", async () => {
      const { bucket, store } = createMemoryR2();
      const key = buildR2Key("demo", "r_1", "app.js");
      store.set(key, {
        body: "console.log(1)",
        httpEtag: '"etag-123"',
        httpMetadata: { contentType: "application/javascript; charset=utf-8" },
      });
      const record = makeRecord({ mode: "public" });

      // Normal 200 emits ETag
      const okRes = await serveAsset(bucket, record, "app.js", new Headers());
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get("ETag")).toBe('"etag-123"');
      expect(await okRes.text()).toBe("console.log(1)");

      // Matching If-None-Match variants all return 304 with empty body
      const matchingHeaders = [
        '"etag-123"',
        'W/"etag-123"',
        "*",
        '"other-1", W/"etag-123", "other-2"',
      ];
      await Promise.all(
        matchingHeaders.map(async (inm) => {
          const res = await serveAsset(
            bucket,
            record,
            "app.js",
            new Headers({ "If-None-Match": inm }),
          );
          expect(res.status).toBe(304);
          expect(res.headers.get("ETag")).toBe('"etag-123"');
          expect(await res.text()).toBe("");
        }),
      );

      // Non-matching If-None-Match returns 200 with full body
      const missRes = await serveAsset(
        bucket,
        record,
        "app.js",
        new Headers({ "If-None-Match": '"different-etag"' }),
      );
      expect(missRes.status).toBe(200);
      expect(missRes.headers.get("ETag")).toBe('"etag-123"');
      expect(await missRes.text()).toBe("console.log(1)");
    });

    it("returns 304 Not Modified when R2 conditional get returns an object with undefined body", async () => {
      const getOptionsSeen: Array<{ onlyIf?: Headers; range?: Headers } | undefined> = [];
      const bucket: R2BucketLike = {
        async get(_key, options) {
          getOptionsSeen.push(options);
          return {
            body: undefined,
            httpEtag: '"r2-cond-etag"',
            httpMetadata: { contentType: "text/html; charset=utf-8" },
          };
        },
        async put() {},
        async delete() {},
        async list() {
          return { objects: [], truncated: false };
        },
      };

      const reqHeaders = new Headers({ "If-Modified-Since": "Wed, 01 Jan 2026 00:00:00 GMT" });
      const res = await serveAsset(bucket, makeRecord({ mode: "public" }), "", reqHeaders);
      expect(res.status).toBe(304);
      expect(res.headers.get("ETag")).toBe('"r2-cond-etag"');
      expect(await res.text()).toBe("");
      expect(getOptionsSeen).toEqual([{ onlyIf: reqHeaders }]);
    });

    it("returns 206 Partial Content with range headers when Range + obj.range + obj.size are present", async () => {
      const getOptionsSeen: Array<{ onlyIf?: Headers; range?: Headers } | undefined> = [];
      const bucket: R2BucketLike = {
        async get(_key, options) {
          getOptionsSeen.push(options);
          return {
            body: "0123456789",
            size: 100,
            httpEtag: '"video-etag"',
            range: { offset: 10, length: 10 },
            httpMetadata: { contentType: "application/octet-stream" },
          };
        },
        async put() {},
        async delete() {},
        async list() {
          return { objects: [], truncated: false };
        },
      };

      const reqHeaders = new Headers({ Range: "bytes=10-19" });
      const res = await serveAsset(bucket, makeRecord({ mode: "public" }), "clip.bin", reqHeaders);
      expect(res.status).toBe(206);
      expect(res.headers.get("Accept-Ranges")).toBe("bytes");
      expect(res.headers.get("Content-Range")).toBe("bytes 10-19/100");
      expect(res.headers.get("Content-Length")).toBe("10");
      expect(res.headers.get("ETag")).toBe('"video-etag"');
      expect(await res.text()).toBe("0123456789");
      expect(getOptionsSeen).toEqual([{ onlyIf: reqHeaders, range: reqHeaders }]);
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
