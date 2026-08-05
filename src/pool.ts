import type { AddonConfig, Env, TokenEntry } from "./types"
import type { PickResponse } from "./quota"
import { dayKey, sha256Hex } from "./util"

function stub(env: Env, configId: string): DurableObjectStub {
	return env.QUOTA.get(env.QUOTA.idFromName(`cfg:${configId}`))
}

async function call<T>(
	env: Env,
	configId: string,
	path: string,
	init?: RequestInit,
): Promise<T> {
	const res = await stub(env, configId).fetch(`https://quota${path}`, init)
	return (await res.json()) as T
}

export function activeTokens(cfg: AddonConfig): TokenEntry[] {
	return cfg.tokens.filter((t) => t.enabled && t.token && t.check?.ok !== false)
}

export async function tokenIdFor(token: string): Promise<string> {
	return sha256Hex(`tok:${token}`, 12)
}

export interface PickedToken {
	entry: TokenEntry
	pick: PickResponse
}

/**
 * Choose which FebBox account should serve this playback.
 * `expectedBytes` is the file size we are about to hand out, so a token is only
 * used when it still has room for the whole file.
 */
export async function pickToken(
	env: Env,
	configId: string,
	cfg: AddonConfig,
	opts: { expectedBytes?: number; stickyKey?: string } = {},
): Promise<{ ok: true; entry: TokenEntry; pick: PickResponse } | { ok: false; pick: PickResponse }> {
	const tokens = activeTokens(cfg)
	if (!tokens.length) return { ok: false, pick: { ok: false, reason: "no-tokens" } }

	const pick = await call<PickResponse>(env, configId, "/pick", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({
			day: dayKey(cfg.resetOffsetMinutes),
			need: Math.max(0, opts.expectedBytes ?? 0),
			rotation: cfg.rotation,
			stickyKey: opts.stickyKey,
			candidates: tokens.map((t) => ({ id: t.id, limit: t.dailyLimitBytes })),
		}),
	})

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
	if (bytes <= 0) return
	await call(env, configId, "/add", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ day: dayKey(cfg.resetOffsetMinutes), id: tokenId, bytes }),
	})
}

/** Put a token in the penalty box after an upstream failure. */
export async function penalizeToken(
	env: Env,
	configId: string,
	tokenId: string,
	ms?: number,
): Promise<void> {
	await call(env, configId, "/penalize", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ id: tokenId, ms }),
	})
}

export async function releaseSticky(
	env: Env,
	configId: string,
	stickyKey: string,
): Promise<void> {
	await call(env, configId, "/release", {
		method: "POST",
		headers: { "content-type": "application/json" },
		body: JSON.stringify({ stickyKey }),
	})
}

export interface PoolStats {
	day: string
	totalLimit: number
	totalUsed: number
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

export async function poolStats(
	env: Env,
	configId: string,
	cfg: AddonConfig,
): Promise<PoolStats> {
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
	return {
		day,
		totalLimit: tokens.filter((t) => t.enabled).reduce((a, t) => a + t.limit, 0),
		totalUsed: tokens.reduce((a, t) => a + t.used, 0),
		tokens,
	}
}

export async function resetUsage(env: Env, configId: string, cfg: AddonConfig): Promise<void> {
	await call(env, configId, `/reset?day=${encodeURIComponent(dayKey(cfg.resetOffsetMinutes))}`)
}
