import { describe, expect, it, vi } from "vitest";
import type { RateLimiter } from "./env.ts";
import { checkRateLimit, getClientIp } from "./ratelimit.ts";

describe("ratelimit", () => {
  it("getClientIp 按 CF-Connecting-IP -> X-Forwarded-For -> unknown 顺序提取", () => {
    const req1 = new Request("https://share.example.com/", {
      headers: {
        "CF-Connecting-IP": " 203.0.113.10 ",
        "X-Forwarded-For": "198.51.100.1, 198.51.100.2",
      },
    });
    expect(getClientIp(req1)).toBe("203.0.113.10");

    const req2 = new Request("https://share.example.com/", {
      headers: { "X-Forwarded-For": " 198.51.100.1 , 198.51.100.2" },
    });
    expect(getClientIp(req2)).toBe("198.51.100.1");

    const req3 = new Request("https://share.example.com/", {
      headers: { "CF-Connecting-IP": "   ", "X-Forwarded-For": "  " },
    });
    expect(getClientIp(req3)).toBe("unknown");

    expect(getClientIp(new Request("https://share.example.com/"))).toBe("unknown");
  });

  it("checkRateLimit 在未绑定时直接放行，绑定时按 limiter 结果返回", async () => {
    expect(await checkRateLimit(undefined, "k1")).toBe(true);

    const limit = vi
      .fn<RateLimiter["limit"]>()
      .mockResolvedValueOnce({ success: true })
      .mockResolvedValueOnce({ success: false });
    const limiter: RateLimiter = { limit };

    expect(await checkRateLimit(limiter, "unlock:1.1.1.1:demo")).toBe(true);
    expect(await checkRateLimit(limiter, "unlock:1.1.1.1:demo")).toBe(false);
    expect(limit).toHaveBeenCalledTimes(2);
    expect(limit).toHaveBeenCalledWith({ key: "unlock:1.1.1.1:demo" });
  });
});
