import { describe, expect, it, vi } from "vitest";
import {
  MAX_TURNSTILE_TOKEN_LENGTH,
  resolveTurnstileConfig,
  TURNSTILE_UNLOCK_ACTION,
  TURNSTILE_VERIFY_URL,
  verifyTurnstileToken,
} from "./turnstile.ts";

describe("turnstile", () => {
  describe("resolveTurnstileConfig", () => {
    it("两个变量均为空或未设置时返回 disabled", () => {
      expect(resolveTurnstileConfig({})).toEqual({ state: "disabled" });
      expect(
        resolveTurnstileConfig({ TURNSTILE_SITE_KEY: "  ", TURNSTILE_SECRET_KEY: "" }),
      ).toEqual({ state: "disabled" });
    });

    it("仅设置其中一个变量时返回 misconfigured", () => {
      expect(resolveTurnstileConfig({ TURNSTILE_SITE_KEY: "site-1" })).toEqual({
        state: "misconfigured",
      });
      expect(resolveTurnstileConfig({ TURNSTILE_SECRET_KEY: "sec-1" })).toEqual({
        state: "misconfigured",
      });
    });

    it("两个变量同时非空时返回 trimmed 后的 enabled", () => {
      expect(
        resolveTurnstileConfig({
          TURNSTILE_SITE_KEY: " site-1 ",
          TURNSTILE_SECRET_KEY: " sec-1 ",
        }),
      ).toEqual({
        state: "enabled",
        siteKey: "site-1",
        secretKey: "sec-1",
      });
    });
  });

  describe("verifyTurnstileToken", () => {
    it("空 token 或超长 token 直接拒绝且不发起网络请求", async () => {
      const fetchFn = vi.fn<typeof fetch>();
      expect(
        await verifyTurnstileToken({
          secretKey: "sec",
          token: "   ",
          expectedHostname: "share.example.com",
          expectedAction: TURNSTILE_UNLOCK_ACTION,
          fetchFn,
        }),
      ).toBe(false);

      expect(
        await verifyTurnstileToken({
          secretKey: "sec",
          token: "a".repeat(MAX_TURNSTILE_TOKEN_LENGTH + 1),
          expectedHostname: "share.example.com",
          expectedAction: TURNSTILE_UNLOCK_ACTION,
          fetchFn,
        }),
      ).toBe(false);

      expect(fetchFn).not.toHaveBeenCalled();
    });

    it("siteverify 通过且 action 与 hostname 均匹配时返回 true，并按需携带 remoteip", async () => {
      const fetchFn = vi.fn<typeof fetch>().mockResolvedValue(
        new Response(
          JSON.stringify({
            success: true,
            action: TURNSTILE_UNLOCK_ACTION,
            hostname: "share.example.com",
          }),
          { status: 200 },
        ),
      );

      const ok = await verifyTurnstileToken({
        secretKey: "sec-key",
        token: "valid-token",
        expectedHostname: "share.example.com",
        expectedAction: TURNSTILE_UNLOCK_ACTION,
        remoteIp: "203.0.113.5",
        fetchFn,
      });
      expect(ok).toBe(true);
      expect(fetchFn).toHaveBeenCalledTimes(1);
      const [url, init] = fetchFn.mock.calls[0];
      expect(url).toBe(TURNSTILE_VERIFY_URL);
      expect(init?.method).toBe("POST");
      const params = init?.body as URLSearchParams;
      expect(params.get("secret")).toBe("sec-key");
      expect(params.get("response")).toBe("valid-token");
      expect(params.get("remoteip")).toBe("203.0.113.5");
    });

    it("remoteIp 为 unknown 或缺省时不附带 remoteip，且使用默认 fetch 分支可被 mock", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            success: true,
            action: TURNSTILE_UNLOCK_ACTION,
            hostname: "share.example.com",
          }),
          { status: 200 },
        ),
      );
      try {
        const ok = await verifyTurnstileToken({
          secretKey: "sec-key",
          token: "valid-token",
          expectedHostname: "share.example.com",
          expectedAction: TURNSTILE_UNLOCK_ACTION,
          remoteIp: "unknown",
        });
        expect(ok).toBe(true);
        const params = fetchSpy.mock.calls[0][1]?.body as URLSearchParams;
        expect(params.has("remoteip")).toBe(false);
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it("success 为 false、action 不匹配或 hostname 不匹配时返回 false", async () => {
      const cases = [
        { success: false, action: "unlock", hostname: "share.example.com" },
        { success: true, action: "other", hostname: "share.example.com" },
        { success: true, action: "unlock", hostname: "evil.example.com" },
      ];
      const results = await Promise.all(
        cases.map((payload) => {
          const fetchFn = vi
            .fn<typeof fetch>()
            .mockResolvedValue(new Response(JSON.stringify(payload), { status: 200 }));
          return verifyTurnstileToken({
            secretKey: "sec",
            token: "tok",
            expectedHostname: "share.example.com",
            expectedAction: TURNSTILE_UNLOCK_ACTION,
            fetchFn,
          });
        }),
      );
      expect(results).toEqual([false, false, false]);
    });

    it("上游非 2xx、非法 JSON 或网络异常均按 Fail-Closed 返回 false", async () => {
      const non2xx = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response("error", { status: 502 }));
      expect(
        await verifyTurnstileToken({
          secretKey: "sec",
          token: "tok",
          expectedHostname: "share.example.com",
          expectedAction: TURNSTILE_UNLOCK_ACTION,
          fetchFn: non2xx,
        }),
      ).toBe(false);

      const badJson = vi
        .fn<typeof fetch>()
        .mockResolvedValue(new Response("not-json", { status: 200 }));
      expect(
        await verifyTurnstileToken({
          secretKey: "sec",
          token: "tok",
          expectedHostname: "share.example.com",
          expectedAction: TURNSTILE_UNLOCK_ACTION,
          fetchFn: badJson,
        }),
      ).toBe(false);

      const netErr = vi.fn<typeof fetch>().mockRejectedValue(new Error("timeout"));
      expect(
        await verifyTurnstileToken({
          secretKey: "sec",
          token: "tok",
          expectedHostname: "share.example.com",
          expectedAction: TURNSTILE_UNLOCK_ACTION,
          fetchFn: netErr,
        }),
      ).toBe(false);
    });
  });
});
