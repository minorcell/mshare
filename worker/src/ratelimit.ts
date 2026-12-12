import type { RateLimiter } from "./env.ts";

/**
 * 提取请求来源 IP：优先 Cloudflare 边缘注入的 CF-Connecting-IP，
 * 其次回退 X-Forwarded-For 首段，缺失时归入 "unknown"。
 */
export function getClientIp(request: Request): string {
  const cfIp = request.headers.get("CF-Connecting-IP")?.trim();
  if (cfIp) return cfIp;

  const forwarded = request.headers.get("X-Forwarded-For")?.split(",")[0]?.trim();
  if (forwarded) return forwarded;

  return "unknown";
}

/**
 * 统一限流检查：未绑定限流器时直接放行，保障向后兼容与测试隔离。
 */
export async function checkRateLimit(
  limiter: RateLimiter | undefined,
  key: string,
): Promise<boolean> {
  if (!limiter) return true;
  const { success } = await limiter.limit({ key });
  return success;
}
