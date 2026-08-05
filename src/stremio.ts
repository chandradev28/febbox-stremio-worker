import { getCinemeta, parseImdbId } from "./cinemeta"
import {
	displayTitle,
	findForTitle,
	getLibrary,
	groupSeries,
	movies,
	searchItems,
} from "./library"
import { qualityBadge } from "./matcher"
import { activeTokens, poolStats } from "./pool"
import type { AddonConfig, DlPayload, Env, LibraryItem } from "./types"
import { decodeJson, encodeJson, hmacShort, humanBytes } from "./util"

export const ADDON_VERSION = "1.0.0"

const CATALOG_PAGE = 100

export function buildManifest(args: {
	cfg?: AddonConfig
	configId?: string
	name: string
}): Record<string, unknown> {
	const { cfg, configId, name } = args
	const tokenCount = cfg ? activeTokens(cfg).length : 0
	const dailyTotal = cfg
		? activeTokens(cfg).reduce((a, t) => a + t.dailyLimitBytes, 0)
		: 0

	const extra = [
		{ name: "search", isRequired: false },
		{ name: "skip", isRequired: false },
	]

	return {
		id: configId ? `org.febbox.pool.${configId.slice(0, 8).toLowerCase()}` : "org.febbox.pool",
		version: ADDON_VERSION,
		name: configId ? name : `${name} (setup required)`,
		description: configId
			? `FebBox library served through ${tokenCount} rotating account token${
					tokenCount === 1 ? "" : "s"
				} (~${humanBytes(dailyTotal)}/day pooled).`
			: "Open the addon configuration page to add your FebBox tokens and share links.",
		logo: "https://www.febbox.com/favicon.ico",
		resources: ["catalog", "meta", "stream"],
		types: ["movie", "series"],
		idPrefixes: ["tt", "fbm:", "fbs:"],
		catalogs: configId
			? [
					{ type: "movie", id: "febbox-movies", name: "FebBox Movies", extra },
					{ type: "series", id: "febbox-series", name: "FebBox Series", extra },
				]
			: [],
		behaviorHints: {
			configurable: true,
			configurationRequired: !configId,
		},
	}
}

// ---------------------------------------------------------------------------
// id helpers
// ---------------------------------------------------------------------------

export function movieId(item: LibraryItem): string {
	return `fbm:${encodeJson({ s: item.shareKey, f: item.fid })}`
}

export function seriesId(shareKey: string, key: string): string {
	return `fbs:${encodeJson({ s: shareKey, k: key })}`
}

export function episodeId(seriesIdValue: string, season: number, episode: number): string {
	return `${seriesIdValue}:${season}:${episode}`
}

function decodePrefixed<T>(id: string, prefix: string): T | null {
	if (!id.startsWith(prefix)) return null
	return decodeJson<T>(id.slice(prefix.length).split(":")[0])
}

// ---------------------------------------------------------------------------
// catalog
// ---------------------------------------------------------------------------

export interface CatalogExtras {
	search?: string
	skip?: number
}

/** Parse `search=foo&skip=100` style extras out of the catalog path. */
export function parseExtras(raw: string): CatalogExtras {
	const out: CatalogExtras = {}
	if (!raw) return out
	for (const part of raw.split("&")) {
		const [k, v = ""] = part.split("=")
		const value = decodeURIComponent(v.replace(/\+/g, " "))
		if (k === "search") out.search = value
		if (k === "skip") out.skip = Number(value) || 0
		if (k === "genre") out.search = out.search ?? value
	}
	return out
}

export async function handleCatalog(args: {
	env: Env
	cfg: AddonConfig
	configId: string
	type: string
	catalogId: string
	extras: CatalogExtras
}): Promise<{ metas: Array<Record<string, unknown>> }> {
	const { env, cfg, configId, type, extras } = args
	const library = await getLibrary(env, cfg, configId)
	const skip = Math.max(0, extras.skip ?? 0)

	if (type === "series") {
		let groups = groupSeries(library)
		if (extras.search) groups = searchItems(groups, extras.search)
		const page = groups.slice(skip, skip + CATALOG_PAGE)
		return {
			metas: page.map((g) => ({
				id: seriesId(g.shareKey, g.key),
				type: "series",
				name: g.title,
				releaseInfo: g.year ? String(g.year) : undefined,
				description: `${g.items.length} episode${g.items.length === 1 ? "" : "s"} on FebBox`,
				poster: undefined,
			})),
		}
	}

	let items = movies(library)
	if (extras.search) {
		items = searchItems(
			items.map((i) => ({ ...i, title: displayTitle(i) })),
			extras.search,
		)
	}
	const page = items.slice(skip, skip + CATALOG_PAGE)
	return {
		metas: page.map((item) => ({
			id: movieId(item),
			type: "movie",
			name: displayTitle(item),
			releaseInfo: item.year ? String(item.year) : undefined,
			description: [item.path, qualityBadge(item), humanBytes(item.size)]
				.filter(Boolean)
				.join(" · "),
		})),
	}
}

// ---------------------------------------------------------------------------
// meta
// ---------------------------------------------------------------------------

export async function handleMeta(args: {
	env: Env
	cfg: AddonConfig
	configId: string
	type: string
	id: string
}): Promise<{ meta: Record<string, unknown> | null }> {
	const { env, cfg, configId, id } = args

	if (id.startsWith("tt")) {
		const { imdbId } = parseImdbId(id)
		const meta = await getCinemeta(env, args.type, imdbId)
		return { meta: meta ? { ...meta, id, type: args.type } : null }
	}

	const library = await getLibrary(env, cfg, configId)

	if (id.startsWith("fbm:")) {
		const ref = decodePrefixed<{ s: string; f: string }>(id, "fbm:")
		const item = library.find((i) => ref && i.shareKey === ref.s && i.fid === ref.f)
		if (!item) return { meta: null }
		return {
			meta: {
				id,
				type: "movie",
				name: displayTitle(item),
				releaseInfo: item.year ? String(item.year) : undefined,
				description: [item.name, item.path, qualityBadge(item), humanBytes(item.size)]
					.filter(Boolean)
					.join("\n"),
			},
		}
	}

	if (id.startsWith("fbs:")) {
		const ref = decodePrefixed<{ s: string; k: string }>(id, "fbs:")
		if (!ref) return { meta: null }
		const group = groupSeries(library).find((g) => g.key === ref.k)
		if (!group) return { meta: null }
		const base = seriesId(group.shareKey, group.key)
		return {
			meta: {
				id: base,
				type: "series",
				name: group.title,
				releaseInfo: group.year ? String(group.year) : undefined,
				description: `${group.items.length} episodes on FebBox`,
				videos: group.items.map((item) => ({
					id: episodeId(base, item.season ?? 1, item.episode ?? 0),
					title: `S${String(item.season ?? 1).padStart(2, "0")}E${String(
						item.episode ?? 0,
					).padStart(2, "0")}${qualityBadge(item) ? ` · ${qualityBadge(item)}` : ""}`,
					season: item.season ?? 1,
					episode: item.episode ?? 0,
					released: undefined,
				})),
			},
		}
	}

	return { meta: null }
}

// ---------------------------------------------------------------------------
// stream
// ---------------------------------------------------------------------------

async function dlUrl(args: {
	env: Env
	base: string
	configId: string
	payload: DlPayload
}): Promise<string> {
	const blob = encodeJson(args.payload)
	const sig = await hmacShort(`${args.configId}:${blob}`, args.env.CONFIG_SECRET)
	return `${args.base}/c/${args.configId}/dl/${blob}/${sig}`
}

function bingeGroup(item: LibraryItem): string {
	return `febbox-${item.shareKey}-${item.height ?? "org"}`
}

async function streamsForItems(args: {
	env: Env
	cfg: AddonConfig
	configId: string
	base: string
	items: LibraryItem[]
}): Promise<Array<Record<string, unknown>>> {
	const { env, cfg, configId, base } = args
	const out: Array<Record<string, unknown>> = []

	for (const item of args.items.slice(0, 30)) {
		const badge = qualityBadge(item)
		const variants: Array<{ q: string; label: string }> = [{ q: "org", label: badge || "Original" }]
		// offer a lighter transcode for big files so the daily pool lasts longer
		if (item.size > 2 * 1024 ** 3) variants.push({ q: "720", label: "720p (saves quota)" })

		for (const variant of variants) {
			const estimatedSize = variant.q === "org" ? item.size : Math.round(item.size * 0.35)
			const url = await dlUrl({
				env,
				base,
				configId,
				payload: { s: item.shareKey, f: item.fid, q: variant.q, sz: estimatedSize, n: item.name },
			})
			out.push({
				name: `FebBox${variant.q === "org" ? "" : " 720p"}`,
				description: [item.name, variant.label, humanBytes(estimatedSize), item.path]
					.filter(Boolean)
					.join("\n"),
				url,
				behaviorHints: {
					bingeGroup: bingeGroup(item),
					notWebReady: cfg.proxyStreams ? false : true,
					videoSize: variant.q === "org" ? item.size : undefined,
					filename: item.name,
				},
			})
		}
	}
	return out
}

function infoStream(title: string, detail: string): Record<string, unknown> {
	return {
		name: "FebBox",
		title: `${title}\n${detail}`,
		externalUrl: "https://www.febbox.com",
	}
}

export async function handleStream(args: {
	env: Env
	cfg: AddonConfig
	configId: string
	base: string
	type: string
	id: string
}): Promise<{ streams: Array<Record<string, unknown>> }> {
	const { env, cfg, configId, base, type, id } = args

	if (!activeTokens(cfg).length) {
		return {
			streams: [infoStream("No tokens configured", "Open the addon settings and add a FebBox token.")],
		}
	}

	const stats = await poolStats(env, configId, cfg)
	if (stats.totalRemaining <= 0) {
		return {
			streams: [
				infoStream(
					"Daily quota exhausted",
					`${humanBytes(stats.totalUsed)} of ${humanBytes(stats.totalLimit)} used today. Add another token or wait for the reset.`,
				),
			],
		}
	}

	const library = await getLibrary(env, cfg, configId)
	let items: LibraryItem[] = []

	if (id.startsWith("fbm:")) {
		const ref = decodePrefixed<{ s: string; f: string }>(id, "fbm:")
		items = library.filter((i) => ref && i.shareKey === ref.s && i.fid === ref.f)
	} else if (id.startsWith("fbs:")) {
		const ref = decodePrefixed<{ s: string; k: string }>(id, "fbs:")
		const tail = id.split(":")
		const season = Number(tail[tail.length - 2])
		const episode = Number(tail[tail.length - 1])
		const group = groupSeries(library).find((g) => g.key === ref?.k)
		items = (group?.items ?? []).filter(
			(i) =>
				!Number.isNaN(season) &&
				!Number.isNaN(episode) &&
				(i.season ?? 1) === season &&
				i.episode === episode,
		)
	} else if (id.startsWith("tt")) {
		const { imdbId, season, episode } = parseImdbId(id)
		const meta = await getCinemeta(env, type, imdbId)
		if (!meta) return { streams: [] }
		items = findForTitle(library, meta.name, meta.year, season, episode)
	}

	if (!items.length) return { streams: [] }

	const streams = await streamsForItems({ env, cfg, configId, base, items })
	streams.push(
		infoStream(
			`Pool: ${humanBytes(stats.totalRemaining)} left today`,
			`${stats.tokens.filter((t) => t.enabled && t.remaining > 0).length} of ${
				stats.tokens.length
			} tokens still have headroom · ${cfg.rotation}`,
		),
	)
	return { streams }
}
