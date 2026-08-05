import type { AddonConfig, Env, TokenEntry } from "./types"
import type { PickResponse } from "./quota"
import { dayKey, sha256Hex } from "./util"

/** Durable Object stubs need an absolute url; the host is arbitrary. */
const DO_ORIGIN = "https://quota.internal"

function stub(env: Env, configId: string): DurableObjectStub {
	return env.QUOTA.get(env.QUOTA.idFromName(`cfg:${configId}`))
}

async function call<T>(env: Env, configId: string, path: string, init?: RequestInit): Promise<T> {
	const res = await stub(env, configId).fetch(`${DO_ORIGIN}${path}`, init)
	return (await res.json()) as T
}

function post(body: unknown): RequestInit {
	return {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify(body),
	}
}

export function activeTokens(cfg: AddonConfig): TokenEntry[] {
	return cfg.tokens.filter((t) => t.enabled && t.token)
}

export async function tokenIdFor(token: string): Promise<string> {
	return sha256Hex(`tok:${token}`, 12)
}

/**
 * Choose which FebBox account should serve this playback.
 * `expectedBytes` is what we are about to hand out, so a token is only picked
 * when it still has room for the whole transfer.
 */
export async function pickToken(
	env: Env,
	configId: string,
	cfg: AddonConfig,
	opts: { expectedBytes?: number; stickyKey?: string; exclude?: string[] } = {},
): Promise<{ ok: true; entry: TokenEntry; pick: PickResponse } | { ok: false; pick: PickResponse }> {
	const exclude = new Set(opts.exclude ?? [])
	const tokens = activeTokens(cfg).filter((t) => !exclude.has(t.id))
	if (!tokens.length) {
		return { ok: false, pick: { ok: false, reason: exclude.size ? "no-tokens-left" : "no-tokens" } }
	}

	const pick = await call<PickResponse>(
		env,
		configId,
		"/pick",
		post({
			day: dayKey(cfg.resetOffsetMinutes),
			need: Math.max(0, Math.round(opts.expectedBytes ?? 0)),
			rotation: cfg.rotation,
			stickyKey: opts.stickyKey,
			candidates: tokens.map((t) => ({ id: t.id, limit: t.dailyLimitBytes })),
		}),
	)

	if (!pick.ok || !pick.tokenId) return { ok: false, pick }
	const entry = tokens.find((t) => t.id === pick.tokenId)
	if (!entry) return { ok: false, pick: { ok: false, reason: "token-vanished" } }
	return { ok: true, entry, pick }
}

export async function addUsage(
	env: Env,
	configId: string,
	cfg: AddonConfig,
	tokenId: string,
	bytes: number,
): Promise<void> {
	if (!(bytes > 0)) return
	await call(env, configId, "/add", post({ day: dayKey(cfg.resetOffsetMinutes), id: tokenId, bytes }))
}

/** Put a token in the penalty box after an upstream failure. */
export async function penalizeToken(
	env: Env,
	configId: string,
	tokenId: string,
	ms?: number,
): Promise<void> {
	await call(env, configId, "/penalize", post({ id: tokenId, ms }))
}

export async function releaseSticky(env: Env, configId: string, stickyKey: string): Promise<void> {
	await call(env, configId, "/release", post({ stickyKey }))
}

export interface PoolStats {
	day: string
	rotation: string
	mode: "exact (proxied)" | "estimate (redirect)"
	totalLimit: number
	totalUsed: number
	totalRemaining: number
	tokens: Array<{
		id: string
		label: string
		account?: string
		enabled: boolean
		limit: number
		used: number
		remaining: number
		percent: number
		coolingUntil?: number
	}>
}

export async function poolStats(env: Env, configId: string, cfg: AddonConfig): Promise<PoolStats> {
	const day = dayKey(cfg.resetOffsetMinutes)
	const res = await call<{ usage: Record<string, number>; cooling: Record<string, number> }>(
		env,
		configId,
		`/stats?day=${encodeURIComponent(day)}`,
	)
	const tokens = cfg.tokens.map((t) => {
		const used = res.usage?.[t.id] ?? 0
		return {
			id: t.id,
			label: t.label,
			account: t.check?.account,
			enabled: t.enabled,
			limit: t.dailyLimitBytes,
			used,
			remaining: Math.max(0, t.dailyLimitBytes - used),
			percent: t.dailyLimitBytes ? Math.min(100, (used / t.dailyLimitBytes) * 100) : 0,
			coolingUntil: res.cooling?.[t.id],
		}
	})
	const enabled = tokens.filter((t) => t.enabled)
	const totalLimit = enabled.reduce((a, t) => a + t.limit, 0)
	const totalUsed = tokens.reduce((a, t) => a + t.used, 0)
	return {
		day,
		rotation: cfg.rotation,
		mode: cfg.proxyStreams ? "exact (proxied)" : "estimate (redirect)",
		totalLimit,
		totalUsed,
		totalRemaining: Math.max(0, totalLimit - totalUsed),
		tokens,
	}
}

export async function resetUsage(env: Env, configId: string, cfg: AddonConfig): Promise<void> {
	await call(env, configId, `/reset?day=${encodeURIComponent(dayKey(cfg.resetOffsetMinutes))}`)
}
