import type { AddonConfig, Env } from "./types"

const te = new TextEncoder()

export function b64urlEncode(bytes: Uint8Array): string {
	let s = ""
	for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i])
	return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "")
}

export function b64urlDecode(input: string): Uint8Array {
	const s = input.replace(/-/g, "+").replace(/_/g, "/")
	const pad = s.length % 4 ? "=".repeat(4 - (s.length % 4)) : ""
	const raw = atob(s + pad)
	const out = new Uint8Array(raw.length)
	for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
	return out
}

export function encodeJson(value: unknown): string {
	return b64urlEncode(te.encode(JSON.stringify(value)))
}

export function decodeJson<T>(blob: string): T | null {
	try {
		return JSON.parse(new TextDecoder().decode(b64urlDecode(blob))) as T
	} catch {
		return null
	}
}

async function aesKey(secret: string, usages: KeyUsage[]): Promise<CryptoKey> {
	const raw = await crypto.subtle.digest("SHA-256", te.encode(secret))
	return crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, usages)
}

/** AES-GCM encrypt a JSON value so tokens are not readable straight out of KV. */
export async function seal(value: unknown, secret: string): Promise<string> {
	const key = await aesKey(secret, ["encrypt"])
	const iv = crypto.getRandomValues(new Uint8Array(12))
	const ct = new Uint8Array(
		await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, te.encode(JSON.stringify(value))),
	)
	const out = new Uint8Array(iv.length + ct.length)
	out.set(iv, 0)
	out.set(ct, iv.length)
	return b64urlEncode(out)
}

export async function unseal<T>(blob: string, secret: string): Promise<T | null> {
	try {
		const bytes = b64urlDecode(blob)
		const key = await aesKey(secret, ["decrypt"])
		const pt = await crypto.subtle.decrypt(
			{ name: "AES-GCM", iv: bytes.slice(0, 12) },
			key,
			bytes.slice(12),
		)
		return JSON.parse(new TextDecoder().decode(pt)) as T
	} catch {
		return null
	}
}

export async function hmacShort(value: string, secret: string): Promise<string> {
	const key = await crypto.subtle.importKey(
		"raw",
		te.encode(secret),
		{ name: "HMAC", hash: "SHA-256" },
		false,
		["sign"],
	)
	const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, te.encode(value)))
	return b64urlEncode(sig.slice(0, 16))
}

export function timingSafeEqual(a: string, b: string): boolean {
	if (a.length !== b.length) return false
	let diff = 0
	for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
	return diff === 0
}

export async function sha256Hex(value: string, len = 64): Promise<string> {
	const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", te.encode(value)))
	let hex = ""
	for (let i = 0; i < digest.length; i++) hex += digest[i].toString(16).padStart(2, "0")
	return hex.slice(0, len)
}

export function randomId(bytes = 16): string {
	return b64urlEncode(crypto.getRandomValues(new Uint8Array(bytes)))
}

export const CORS_HEADERS: Record<string, string> = {
	"access-control-allow-origin": "*",
	"access-control-allow-headers": "*",
	"access-control-allow-methods": "GET,POST,HEAD,OPTIONS",
	"access-control-expose-headers": "content-length,content-range,accept-ranges",
}

export function json(data: unknown, init: ResponseInit = {}): Response {
	return new Response(JSON.stringify(data), {
		...init,
		headers: {
			"content-type": "application/json; charset=utf-8",
			"cache-control": "no-store",
			...CORS_HEADERS,
			...(init.headers as Record<string, string> | undefined),
		},
	})
}

export function html(body: string, init: ResponseInit = {}): Response {
	return new Response(body, {
		...init,
		headers: {
			"content-type": "text/html; charset=utf-8",
			"cache-control": "no-store",
			...CORS_HEADERS,
			...(init.headers as Record<string, string> | undefined),
		},
	})
}

export function humanBytes(n: number): string {
	if (!Number.isFinite(n) || n <= 0) return "0 B"
	const units = ["B", "KB", "MB", "GB", "TB", "PB"]
	const i = Math.min(units.length - 1, Math.floor(Math.log(n) / Math.log(1024)))
	const v = n / 1024 ** i
	return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(v >= 10 ? 1 : 2)} ${units[i]}`
}

export function parseBytes(input: string | number | undefined, fallback: number): number {
	if (typeof input === "number" && Number.isFinite(input)) return input
	if (!input) return fallback
	const m = String(input)
		.trim()
		.match(/^([\d.]+)\s*([KMGT]?)i?B?$/i)
	if (!m) return fallback
	const mult: Record<string, number> = { "": 1, K: 1024, M: 1024 ** 2, G: 1024 ** 3, T: 1024 ** 4 }
	return Math.round(Number(m[1]) * (mult[m[2].toUpperCase()] ?? 1))
}

/** Day bucket used for quota accounting, shifted by resetOffsetMinutes. */
export function dayKey(offsetMinutes = 0, now = Date.now()): string {
	const d = new Date(now + offsetMinutes * 60_000)
	return d.toISOString().slice(0, 10)
}

export function msUntilNextReset(offsetMinutes = 0, now = Date.now()): number {
	const shifted = now + offsetMinutes * 60_000
	const next = Date.UTC(
		new Date(shifted).getUTCFullYear(),
		new Date(shifted).getUTCMonth(),
		new Date(shifted).getUTCDate() + 1,
	)
	return next - shifted
}

export function baseUrl(request: Request, env: Env): string {
	if (env.PUBLIC_URL) return env.PUBLIC_URL.replace(/\/+$/, "")
	const u = new URL(request.url)
	return `${u.protocol}//${u.host}`
}

export function defaultConfig(env: Env): AddonConfig {
	const now = Date.now()
	return {
		v: 1,
		createdAt: now,
		updatedAt: now,
		tokens: [],
		shares: [],
		rotation: "least-used",
		proxyStreams: false,
		estimateFraction: 1,
		resetOffsetMinutes: 0,
		crawl: { maxFiles: 4000, maxDepth: 6, ttlSeconds: 21_600 },
	}
}

export function escapeHtml(s: string): string {
	return s
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
}

export function maskToken(token: string): string {
	if (token.length <= 8) return "*".repeat(token.length)
	return `${token.slice(0, 4)}${"*".repeat(Math.min(20, token.length - 8))}${token.slice(-4)}`
}
