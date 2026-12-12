import type { Env } from "./env.ts";

export const TURNSTILE_VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
export const TURNSTILE_UNLOCK_ACTION = "unlock";
export const MAX_TURNSTILE_TOKEN_LENGTH = 2048;

export type TurnstileConfig =
  | { state: "disabled" }
  | { state: "misconfigured" }
  | { state: "enabled"; siteKey: string; secretKey: string };

/**
 * 解析 Turnstile 配置状态：
 * - 两个变量均为空：disabled（跳过）
 * - 仅配置其一：misconfigured（Fail-Closed 返回 503）
 * - 同时非空：enabled
 */
export function resolveTurnstileConfig(
  env: Pick<Env, "TURNSTILE_SITE_KEY" | "TURNSTILE_SECRET_KEY">,
): TurnstileConfig {
  const siteKey = env.TURNSTILE_SITE_KEY?.trim() ?? "";
  const secretKey = env.TURNSTILE_SECRET_KEY?.trim() ?? "";

  if (!siteKey && !secretKey) {
    return { state: "disabled" };
  }
  if (!siteKey || !secretKey) {
    return { state: "misconfigured" };
  }
  return { state: "enabled", siteKey, secretKey };
}

export interface VerifyTurnstileParams {
  secretKey: string;
  token: string;
  expectedHostname: string;
  expectedAction: string;
  remoteIp?: string;
  fetchFn?: typeof fetch;
}

/**
 * 服务端调用 Cloudflare Turnstile siteverify 校验一次性人机凭证。
 * 任何网络异常、超时、非 2xx、非法 JSON 或 action/hostname 不匹配均按 Fail-Closed 返回 false。
 */
export async function verifyTurnstileToken(params: VerifyTurnstileParams): Promise<boolean> {
  const token = params.token.trim();
  if (!token || token.length > MAX_TURNSTILE_TOKEN_LENGTH) {
    return false;
  }

  const body = new URLSearchParams({
    secret: params.secretKey,
    response: token,
  });
  if (params.remoteIp && params.remoteIp !== "unknown") {
    body.set("remoteip", params.remoteIp);
  }

  const fetchImpl = params.fetchFn ?? fetch;
  try {
    const res = await fetchImpl(TURNSTILE_VERIFY_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      return false;
    }
    const data = (await res.json()) as {
      success?: unknown;
      action?: unknown;
      hostname?: unknown;
    };
    return (
      data.success === true &&
      data.action === params.expectedAction &&
      data.hostname === params.expectedHostname
    );
  } catch {
    return false;
  }
}
