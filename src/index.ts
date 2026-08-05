import { febFetch, parseShareKey, testShare, testToken } from "./febbox"
import { invalidateIndex } from "./library"
import { activeTokens, poolStats, resetUsage, tokenIdFor } from "./pool"
import { QuotaCounter } from "./quota"
import { buildManifest, handleCatalog, handleMeta, handleStream, parseExtras } from "./stremio"
import { handleDl } from "./dl"
import type { AddonConfig, DlPayload, Env, Rotation, ShareEntry, TokenEntry } from "./types"
import { configurePage, statsPage } from "./ui"
import {
	CORS_HEADERS,
	baseUrl,
	decodeJson,
	defaultConfig,
	hmacShort,
	html,
	json,
	parseBytes,
	randomId,
	seal,
	timingSafeEqual,
	unseal,
} from "./util"

export { QuotaCounter }

const GIB = 1024 ** 3
const MAX_TOKENS = 25
const MAX_SHARES = 10

/** Host used to build the "open in Stremio Web" link. */
const STREMIO_WEB_HOST = "web.stremio.com"

function addonName(env: Env): string {
	return env.ADDON_NAME || "FebBox"
}

function defaultLimit(env: Env): number {
	return parseBytes(env.DEFAULT_DAILY_LIMIT_BYTES, 10 * GIB)
}

function webInstallLink(manifestUrl: string): string {
	const scheme = "https"
	const path = "/#/addons?addon="
	return `${scheme}://${STREMIO_WEB_HOST}${path}${encodeURIComponent(manifestUrl)}`
}

async function loadConfig(env: Env, id: string): Promise<AddonConfig | null> {
	const blob = await env.CONFIGS.get(`cfg:${id}`)
	if (!blob) return null
	return unseal<AddonConfig>(blob, env.CONFIG_SECRET)
}

async function saveConfig(env: Env, id: string, cfg: AddonConfig): Promise<void> {
	await env.CONFIGS.put(`cfg:${id}`, await seal(cfg, env.CONFIG_SECRET))
}

interface SaveBody {
	id?: string
	tokens?: Array<{
		id?: string
		token?: string
		label?: string
		limitGb?: number
		enabled?: boolean
	}>
	shares?: Array<{ key?: string; pwd?: string; label?: string; rootId?: string }>
	rotation?: Rotation
	proxyStreams?: boolean
	estimateFraction?: number
	resetOffsetMinutes?: number
	crawl?: { maxFiles?: number; maxDepth?: number; ttlSeconds?: number }
}

/**
 * Save handler. Nothing is persisted until FebBox itself has accepted every
 * token and every share, so a dead cookie can never enter the pool.
 */
async function handleSaveConfig(request: Request, env: Env): Promise<Response> {
	const body = (await request.json().catch(() => null)) as SaveBody | null
	if (!body) return json({ ok: false, error: "Invalid JSON body" }, { status: 400 })

	const existing = body.id ? await loadConfig(env, body.id) : null
	if (body.id && !existing) {
		return json({ ok: false, error: "Unknown install id" }, { status: 404 })
	}

	const rows = (body.tokens ?? []).slice(0, MAX_TOKENS)
	if (!rows.length) return json({ ok: false, error: "Add at least one token" }, { status: 400 })

	// resolve each row to a real cookie value (blank means "keep the saved one")
	const prepared = rows.map((row, i) => {
		const typed = (row.token ?? "").trim()
		const saved = row.id ? existing?.tokens.find((t) => t.id === row.id)?.token : undefined
		return {
			value: typed || saved || "",
			label: (row.label ?? "").trim() || `Account ${i + 1}`,
			limitBytes: Math.max(
				64 * 1024 * 1024,
				Math.round((row.limitGb ?? defaultLimit(env) / GIB) * GIB),
			),
			enabled: row.enabled !== false,
		}
	})

	const tokenResults = await Promise.all(
		prepared.map(async (p) => {
			if (!p.value) return { label: p.label, ok: false, message: "Missing token value" }
			const res = await testToken(p.value)
			return { label: p.label, ...res }
		}),
	)

	const shareRows = (body.shares ?? [])
		.map((s) => ({
			key: parseShareKey(s.key ?? ""),
			pwd: (s.pwd ?? "").trim() || undefined,
			label: (s.label ?? "").trim() || undefined,
			rootId: (s.rootId ?? "").trim() || undefined,
		}))
		.filter((s) => s.key)
		.slice(0, MAX_SHARES)

	if (!shareRows.length) {
		return json({ ok: false, error: "Add at least one share link", tokenResults }, { status: 400 })
	}

	const shareResults = await Promise.all(
		shareRows.map(async (s) => ({
			key: s.key,
			...(await testShare({ shareKey: s.key, pwd: s.pwd })),
		})),
	)

	if (tokenResults.some((r) => !r.ok) || shareResults.some((r) => !r.ok)) {
		return json(
			{
				ok: false,
				error: "FebBox rejected part of this configuration, nothing was saved",
				tokenResults,
				shareResults,
			},
			{ status: 400 },
		)
	}

	const tokens: TokenEntry[] = []
	for (let i = 0; i < prepared.length; i++) {
		const p = prepared[i]
		const id = await tokenIdFor(p.value)
		if (tokens.some((t) => t.id === id)) continue // same cookie pasted twice
		tokens.push({
			id,
			label: p.label,
			token: p.value,
			dailyLimitBytes: p.limitBytes,
			enabled: p.enabled,
			addedAt: existing?.tokens.find((t) => t.id === id)?.addedAt ?? Date.now(),
			check: {
				ok: true,
				at: Date.now(),
				account: tokenResults[i].account,
				message: tokenResults[i].message,
			},
		})
	}

	const fallback = defaultConfig(env)
	const cfg: AddonConfig = {
		...fallback,
		...(existing ?? {}),
		v: 1,
		createdAt: existing?.createdAt ?? Date.now(),
		updatedAt: Date.now(),
		tokens,
		shares: shareRows as ShareEntry[],
		rotation: body.rotation ?? existing?.rotation ?? "least-used",
		proxyStreams: body.proxyStreams ?? existing?.proxyStreams ?? false,
		estimateFraction: Math.min(1, Math.max(0.1, body.estimateFraction ?? 1)),
		resetOffsetMinutes: Number.isFinite(body.resetOffsetMinutes)
			? Number(body.resetOffsetMinutes)
			: (existing?.resetOffsetMinutes ?? 0),
		crawl: {
			maxFiles: Math.min(20000, Math.max(100, body.crawl?.maxFiles ?? fallback.crawl.maxFiles)),
			maxDepth: Math.min(12, Math.max(1, body.crawl?.maxDepth ?? fallback.crawl.maxDepth)),
			ttlSeconds: Math.max(60, body.crawl?.ttlSeconds ?? fallback.crawl.ttlSeconds),
		},
	}

	const id = body.id ?? randomId(16)
	await saveConfig(env, id, cfg)
	// the share set or crawl limits may have changed, so drop the cached index
	if (existing) await invalidateIndex(env, cfg, id)

	const origin = baseUrl(request, env)
	const manifestUrl = `${origin}/c/${id}/manifest.json`

	return json({
		ok: true,
		id,
		manifestUrl,
		installUrl: manifestUrl.replace(/^https?:\/\//, "stremio://"),
		webInstallUrl: webInstallLink(manifestUrl),
		configureUrl: `${origin}/c/${id}/configure`,
		statsUrl: `${origin}/c/${id}/stats`,
		tokenCount: tokens.length,
		dailyPoolGb: activeTokens(cfg).reduce((a, t) => a + t.dailyLimitBytes, 0) / GIB,
		tokenResults,
		shareResults,
	})
}

async function handleConfigRoutes(args: {
	request: Request
	env: Env
	ctx: ExecutionContext
	configId: string
	rest: string
}): Promise<Response> {
	const { request, env, ctx, configId, rest } = args
	const cfg = await loadConfig(env, configId)
	if (!cfg) return json({ error: "Unknown install id" }, { status: 404 })
	const base = baseUrl(request, env)

	if (rest === "/manifest.json") {
		return json(buildManifest({ cfg, configId, name: addonName(env) }), {
			headers: { "cache-control": "public, max-age=300" },
		})
	}

	if (rest === "/configure") {
		return html(
			configurePage({
				base,
				configId,
				cfg,
				defaultLimitBytes: defaultLimit(env),
				addonName: addonName(env),
			}),
		)
	}

	if (rest === "/stats") return html(statsPage(configId, base))
	if (rest === "/api/stats") return json(await poolStats(env, configId, cfg))

	if (rest === "/api/reindex") {
		const cleared = await invalidateIndex(env, cfg, configId)
		return json({ ok: true, cleared })
	}

	if (rest === "/api/reset-usage") {
		await resetUsage(env, configId, cfg)
		return json({ ok: true })
	}

	// raw FebBox passthrough, for when an endpoint shape changes upstream
	if (rest === "/api/debug") {
		const url = new URL(request.url)
		const path = url.searchParams.get("path") || "/console/user_info"
		if (!path.startsWith("/")) return json({ error: "path must start with /" }, { status: 400 })
		const tokenId = url.searchParams.get("tokenId")
		const entry = tokenId ? cfg.tokens.find((t) => t.id === tokenId) : activeTokens(cfg)[0]
		const query: Record<string, string> = {}
		url.searchParams.forEach((value, key) => {
			if (key !== "path" && key !== "tokenId") query[key] = value
		})
		const res = await febFetch(path, { token: entry?.token, query })
		const text = await res.text()
		return json({
			path,
			tokenLabel: entry?.label,
			status: res.status,
			contentType: res.headers.get("content-type"),
			length: text.length,
			body: text.slice(0, 20_000),
		})
	}

	const catalog = rest.match(/^\/catalog\/([^/]+)\/([^/]+?)(?:\/(.+))?\.json$/)
	if (catalog) {
		const result = await handleCatalog({
			env,
			cfg,
			configId,
			type: catalog[1],
			catalogId: catalog[2],
			extras: parseExtras(catalog[3] ?? ""),
		})
		return json(result, { headers: { "cache-control": "public, max-age=120" } })
	}

	const meta = rest.match(/^\/meta\/([^/]+)\/(.+)\.json$/)
	if (meta) {
		const result = await handleMeta({
			env,
			cfg,
			configId,
			type: meta[1],
			id: decodeURIComponent(meta[2]),
		})
		if (!result.meta) return json({ meta: null }, { status: 404 })
		return json(result, { headers: { "cache-control": "public, max-age=120" } })
	}

	const stream = rest.match(/^\/stream\/([^/]+)\/(.+)\.json$/)
	if (stream) {
		const result = await handleStream({
			env,
			cfg,
			configId,
			base,
			type: stream[1],
			id: decodeURIComponent(stream[2]),
		})
		return json(result)
	}

	const dl = rest.match(/^\/dl\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_-]+)$/)
	if (dl) {
		const expected = await hmacShort(`${configId}:${dl[1]}`, env.CONFIG_SECRET)
		if (!timingSafeEqual(expected, dl[2])) {
			return new Response("Bad signature", { status: 403, headers: CORS_HEADERS })
		}
		const payload = decodeJson<DlPayload>(dl[1])
		if (!payload?.f) {
			return new Response("Bad payload", { status: 400, headers: CORS_HEADERS })
		}
		return handleDl({ request, env, ctx, cfg, configId, payload })
	}

	return json({ error: "Not found" }, { status: 404 })
}

export default {
	async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
		if (request.method === "OPTIONS") {
			return new Response(null, { status: 204, headers: CORS_HEADERS })
		}

		const url = new URL(request.url)
		const path = url.pathname.replace(/\/{2,}/g, "/").replace(/\/$/, "") || "/"

		if (!env.CONFIG_SECRET) {
			return json(
				{
					error:
						"CONFIG_SECRET is not set. Run `npx wrangler secret put CONFIG_SECRET`, or add it to .dev.vars for local dev.",
				},
				{ status: 500 },
			)
		}

		try {
			if (path === "/") {
				return new Response(null, { status: 302, headers: { location: "/configure" } })
			}

			if (path === "/configure") {
				return html(
					configurePage({
						base: baseUrl(request, env),
						defaultLimitBytes: defaultLimit(env),
						addonName: addonName(env),
					}),
				)
			}

			if (path === "/manifest.json") {
				return json(buildManifest({ name: addonName(env) }))
			}

			if (path === "/api/test-token" && request.method === "POST") {
				const body = (await request.json().catch(() => null)) as {
					token?: string
					configId?: string
					tokenId?: string
				} | null
				let value = (body?.token ?? "").trim()
				if (!value && body?.configId && body?.tokenId) {
					const cfg = await loadConfig(env, body.configId)
					value = cfg?.tokens.find((t) => t.id === body.tokenId)?.token ?? ""
				}
				if (!value) return json({ ok: false, message: "No token supplied" }, { status: 400 })
				return json(await testToken(value))
			}

			if (path === "/api/test-share" && request.method === "POST") {
				const body = (await request.json().catch(() => null)) as {
					shareKey?: string
					pwd?: string
				} | null
				const key = parseShareKey(body?.shareKey ?? "")
				if (!key) return json({ ok: false, message: "No share key supplied" }, { status: 400 })
				return json({ key, ...(await testShare({ shareKey: key, pwd: body?.pwd })) })
			}

			if (path === "/api/config" && request.method === "POST") {
				return handleSaveConfig(request, env)
			}

			const scoped = path.match(/^\/c\/([A-Za-z0-9_-]{8,64})(\/.*)?$/)
			if (scoped) {
				return handleConfigRoutes({
					request,
					env,
					ctx,
					configId: scoped[1],
					rest: scoped[2] ?? "/manifest.json",
				})
			}

			return json({ error: "Not found", hint: "Start at /configure" }, { status: 404 })
		} catch (err) {
			return json({ error: "Worker error", message: (err as Error).message }, { status: 500 })
		}
	},
}
