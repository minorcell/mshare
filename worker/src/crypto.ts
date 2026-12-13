/**
 * 基于 Web Crypto API 的口令生成、常量时间比对与 AES-GCM 对称加解密。
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** 生成指定字节长度的十六进制随机字符串（默认 12 字节 = 24 位 hex） */
export function randomHex(bytes = 12): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** 常量时间字符串比对，防止口令校验时序侧信道泄露 */
export function timingSafeEqual(a: string, b: string): boolean {
  if (!a || !b || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

async function deriveAesKey(secret: string): Promise<CryptoKey> {
  const digest = await crypto.subtle.digest("SHA-256", textEncoder.encode(secret));
  return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

function toBase64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  const bin = atob(b64);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** 使用 AES-GCM 加密明文口令，输出 "iv.ciphertext"（Base64） */
export async function encryptToken(plaintext: string, secret: string): Promise<string> {
  const key = await deriveAesKey(secret);
  const iv = new Uint8Array(12);
  crypto.getRandomValues(iv);
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    key,
    textEncoder.encode(plaintext),
  );
  return `${toBase64(iv)}.${toBase64(new Uint8Array(encrypted))}`;
}

/** 解密由 encryptToken 生成的密文 */
export async function decryptToken(payload: string, secret: string): Promise<string> {
  const dot = payload.indexOf(".");
  if (dot <= 0) {
    throw new Error("密文格式无效");
  }
  const iv = fromBase64(payload.slice(0, dot));
  const data = fromBase64(payload.slice(dot + 1));
  const key = await deriveAesKey(secret);
  const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data);
  return textDecoder.decode(decrypted);
}

async function computeAdminSessionMac(
  expiresAtMs: number,
  adminToken: string,
  adminSecret: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    textEncoder.encode(adminSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const payload = `mshare-admin-session:${expiresAtMs}:${adminToken}`;
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, textEncoder.encode(payload)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** 签发带过期时间的无状态 Admin 会话 Cookie 值（与 ADMIN_TOKEN 绑定） */
export async function signAdminSession(
  adminToken: string,
  adminSecret: string,
  expiresAtMs: number,
): Promise<string> {
  const mac = await computeAdminSessionMac(expiresAtMs, adminToken, adminSecret);
  return `${expiresAtMs}.${mac}`;
}

/** 校验 Admin 会话 Cookie：检查格式、过期时间与常量时间 HMAC 签名 */
export async function verifyAdminSession(
  value: string,
  adminToken: string,
  adminSecret: string,
  nowMs = Date.now(),
): Promise<boolean> {
  const dot = value.indexOf(".");
  if (dot <= 0) return false;
  const expRaw = value.slice(0, dot);
  const mac = value.slice(dot + 1);
  if (!/^\d+$/.test(expRaw) || !mac) return false;
  const expiresAtMs = Number(expRaw);
  if (!Number.isSafeInteger(expiresAtMs) || expiresAtMs <= nowMs) return false;
  const expected = await computeAdminSessionMac(expiresAtMs, adminToken, adminSecret);
  return timingSafeEqual(mac, expected);
}
