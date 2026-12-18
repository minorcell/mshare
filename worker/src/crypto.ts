/**
 * 基于 Web Crypto API 的口令生成、常量时间比对与 AES-GCM 对称加解密。
 */

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

/** Generate a hex random string of the specified byte length (default 12 bytes = 24 hex chars) */
export function randomHex(bytes = 12): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Unambiguous Base58 alphabet (excludes 0, O, I, l, 1; ~5.858 bits/char) */
export const TOKEN_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const TOKEN_REJECT_THRESHOLD = Math.floor(256 / TOKEN_ALPHABET.length) * TOKEN_ALPHABET.length;

/**
 * Generate a URL-safe, visually unambiguous random share token using CSPRNG rejection sampling
 * to avoid modulo bias (default 12 chars ≈ 70.3 bits of entropy).
 */
export function randomToken(length = 12): string {
  const chars: string[] = [];
  const buf = new Uint8Array(Math.max(16, length * 2));
  while (chars.length < length) {
    crypto.getRandomValues(buf);
    for (const byte of buf) {
      if (byte < TOKEN_REJECT_THRESHOLD) {
        chars.push(TOKEN_ALPHABET[byte % TOKEN_ALPHABET.length]);
        if (chars.length === length) break;
      }
    }
  }
  return chars.join("");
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

const MAX_KEY_CACHE_SIZE = 8;
const aesKeyCache = new Map<string, Promise<CryptoKey>>();
const hmacKeyCache = new Map<string, Promise<CryptoKey>>();

function assertSecret(secret: string): void {
  if (!secret || !secret.trim()) {
    throw new Error("ADMIN_SECRET is required");
  }
}

async function deriveAesKey(secret: string): Promise<CryptoKey> {
  assertSecret(secret);
  const cached = aesKeyCache.get(secret);
  if (cached) return cached;
  if (aesKeyCache.size >= MAX_KEY_CACHE_SIZE) {
    aesKeyCache.clear();
  }
  const keyPromise = crypto.subtle
    .digest("SHA-256", textEncoder.encode(secret))
    .then((digest) =>
      crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]),
    );
  aesKeyCache.set(secret, keyPromise);
  return keyPromise;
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
    throw new Error("Invalid ciphertext format");
  }
  const iv = fromBase64(payload.slice(0, dot));
  const data = fromBase64(payload.slice(dot + 1));
  const key = await deriveAesKey(secret);
  const decrypted = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data);
  return textDecoder.decode(decrypted);
}

async function deriveHmacKey(secret: string): Promise<CryptoKey> {
  assertSecret(secret);
  const cached = hmacKeyCache.get(secret);
  if (cached) return cached;
  if (hmacKeyCache.size >= MAX_KEY_CACHE_SIZE) {
    hmacKeyCache.clear();
  }
  const keyPromise = crypto.subtle.importKey(
    "raw",
    textEncoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  hmacKeyCache.set(secret, keyPromise);
  return keyPromise;
}

async function computeHmacHex(payload: string, secret: string): Promise<string> {
  const key = await deriveHmacKey(secret);
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, textEncoder.encode(payload)));
  return Array.from(sig, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function computeAdminSessionMac(
  expiresAtMs: number,
  adminToken: string,
  adminSecret: string,
): Promise<string> {
  return computeHmacHex(`mshare-admin-session:${expiresAtMs}:${adminToken}`, adminSecret);
}

/** Issue a stateless signed Admin session cookie value bound to ADMIN_TOKEN */
export async function signAdminSession(
  adminToken: string,
  adminSecret: string,
  expiresAtMs: number,
): Promise<string> {
  const mac = await computeAdminSessionMac(expiresAtMs, adminToken, adminSecret);
  return `${expiresAtMs}.${mac}`;
}

/** Verify an Admin session cookie value: format, expiration, and constant-time HMAC */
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

async function computeShareSessionMac(
  slug: string,
  expiresAtMs: number,
  shareToken: string,
  adminSecret: string,
): Promise<string> {
  return computeHmacHex(`mshare-share-session:${slug}:${expiresAtMs}:${shareToken}`, adminSecret);
}

/** Issue a stateless signed share session cookie value bound to slug and current share token */
export async function signShareSession(
  slug: string,
  shareToken: string,
  adminSecret: string,
  expiresAtMs: number,
): Promise<string> {
  const mac = await computeShareSessionMac(slug, expiresAtMs, shareToken, adminSecret);
  return `${expiresAtMs}.${mac}`;
}

/** Verify a signed share session cookie value: format, expiration, and constant-time HMAC */
export async function verifyShareSession(
  value: string,
  slug: string,
  shareToken: string,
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
  const expected = await computeShareSessionMac(slug, expiresAtMs, shareToken, adminSecret);
  return timingSafeEqual(mac, expected);
}
