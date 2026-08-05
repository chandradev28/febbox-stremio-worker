import type { Env } from "./types"

export interface CinemetaMeta {
	id: string
	type: string
	name: string
	year?: number
	poster?: string
	background?: string
	description?: string
	videos?: Array<{ season?: number; episode?: number; name?: string; title?: string }>
}

const CINEMETA = "https://v3-cinemeta.strem.io"

/** Resolve an imdb id to a title/year so filenames can be matched against it. */
export async function getCinemeta(
	env: Env,
	type: string,
	imdbId: string,
): Promise<CinemetaMeta | null> {
	const kind = type === "series" ? "series" : "movie"
	const cacheKey = `cinemeta:${kind}:${imdbId}`
	const cached = await env.CACHE.get(cacheKey, "json")
	if (cached) return cached as CinemetaMeta

	try {
		const res = await fetch(`${CINEMETA}/meta/${kind}/${encodeURIComponent(imdbId)}.json`)
		if (!res.ok) return null
		const body = (await res.json()) as { meta?: any }
		const meta = body?.meta
		if (!meta?.name) return null
		const yearMatch = String(meta.year ?? meta.releaseInfo ?? "").match(/\d{4}/)
		const normalized: CinemetaMeta = {
			id: meta.id ?? imdbId,
			type: kind,
			name: String(meta.name),
			year: yearMatch ? Number(yearMatch[0]) : undefined,
			poster: meta.poster,
			background: meta.background,
			description: meta.description,
			videos: Array.isArray(meta.videos)
				? meta.videos.map((v: any) => ({
						season: v.season,
						episode: v.episode,
						name: v.name ?? v.title,
					}))
				: undefined,
		}
		await env.CACHE.put(cacheKey, JSON.stringify(normalized), { expirationTtl: 86_400 })
		return normalized
	} catch {
		return null
	}
}

/** Split a stremio series id: tt1234567:1:5 -> imdb id, season, episode */
export function parseImdbId(id: string): { imdbId: string; season?: number; episode?: number } {
	const parts = id.split(":")
	return {
		imdbId: parts[0],
		season: parts[1] !== undefined ? Number(parts[1]) : undefined,
		episode: parts[2] !== undefined ? Number(parts[2]) : undefined,
	}
}
