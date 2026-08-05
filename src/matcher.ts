import type { LibraryItem } from "./types"

export const VIDEO_EXTS = new Set([
	"mkv",
	"mp4",
	"avi",
	"m4v",
	"mov",
	"ts",
	"m2ts",
	"webm",
	"flv",
	"wmv",
	"mpg",
	"mpeg",
	"divx",
	"rmvb",
])

export function extOf(name: string): string {
	const i = name.lastIndexOf(".")
	return i > 0 ? name.slice(i + 1).toLowerCase() : ""
}

export function isVideo(name: string): boolean {
	return VIDEO_EXTS.has(extOf(name))
}

const TAG_WORDS = [
	"2160p",
	"1080p",
	"720p",
	"480p",
	"4k",
	"uhd",
	"hdr10\\+",
	"hdr",
	"dv",
	"dolby[.\\s-]?vision",
	"remux",
	"bluray",
	"blu[.\\s-]?ray",
	"web[.\\s-]?dl",
	"web[.\\s-]?rip",
	"webrip",
	"hdrip",
	"brrip",
	"dvdrip",
	"hdtv",
	"cam",
	"x264",
	"x265",
	"h264",
	"h265",
	"hevc",
	"av1",
	"10bit",
	"atmos",
	"truehd",
	"dts[.\\s-]?hd",
	"dts",
	"ddp?5[.\\s]?1",
	"aac",
	"eac3",
	"ac3",
	"dual[.\\s-]?audio",
	"multi",
	"hindi",
	"tamil",
	"telugu",
	"english",
	"esub",
	"msub",
	"proper",
	"repack",
	"extended",
	"uncut",
	"imax",
]

const TAG_RE = new RegExp(`\\b(${TAG_WORDS.join("|")})\\b`, "gi")

export interface ParsedName {
	title: string
	year?: number
	season?: number
	episode?: number
	height?: number
	tags: string[]
}

export function guessHeight(name: string): number | undefined {
	const m = name.match(/\b(2160|1440|1080|720|576|480|360)\s*[pi]?\b/i)
	if (m) return Number(m[1])
	if (/\b(4k|uhd)\b/i.test(name)) return 2160
	return undefined
}

function cleanTitle(raw: string): string {
	return raw
		.replace(/\.(?:[a-z0-9]{2,4})$/i, "")
		.replace(/[._]+/g, " ")
		.replace(/[\[\]{}()]/g, " ")
		.replace(TAG_RE, " ")
		.replace(/\b(?:www\.[^\s]+|@\S+)\b/gi, " ")
		.replace(/\s*-\s*[A-Za-z0-9]+$/, "")
		.replace(/\s{2,}/g, " ")
		.trim()
		.replace(/^[-\s]+|[-\s]+$/g, "")
}

/** Best-effort parse of a release filename. */
export function parseName(name: string): ParsedName {
	const tags = Array.from(new Set((name.match(TAG_RE) ?? []).map((t) => t.toLowerCase())))
	const height = guessHeight(name)

	let season: number | undefined
	let episode: number | undefined
	let cutAt = name.length

	const patterns: Array<{ re: RegExp; s: number; e: number }> = [
		{ re: /\bS(\d{1,2})[\s._-]*E(\d{1,3})\b/i, s: 1, e: 2 },
		{ re: /\bSeason[\s._-]*(\d{1,2})[\s._-]*Episode[\s._-]*(\d{1,3})\b/i, s: 1, e: 2 },
		{ re: /\b(\d{1,2})x(\d{1,3})\b/i, s: 1, e: 2 },
	]
	for (const p of patterns) {
		const m = name.match(p.re)
		if (m) {
			season = Number(m[p.s])
			episode = Number(m[p.e])
			cutAt = Math.min(cutAt, m.index ?? cutAt)
			break
		}
	}
	if (episode === undefined) {
		const m = name.match(/\b(?:E|EP|Episode)[\s._-]*(\d{1,3})\b/i)
		if (m) {
			episode = Number(m[1])
			cutAt = Math.min(cutAt, m.index ?? cutAt)
			const sm = name.match(/\b(?:S|Season)[\s._-]*(\d{1,2})\b/i)
			if (sm) season = Number(sm[1])
		}
	}

	let year: number | undefined
	const ym = name.slice(0, cutAt).match(/\b(19\d{2}|20\d{2})\b/g)
	if (ym?.length) {
		const y = Number(ym[ym.length - 1])
		if (y >= 1900 && y <= new Date().getUTCFullYear() + 2) {
			year = y
			const idx = name.lastIndexOf(String(y))
			if (idx > 2) cutAt = Math.min(cutAt, idx)
		}
	}

	const title = cleanTitle(name.slice(0, cutAt)) || cleanTitle(name)
	return { title, year, season, episode, height, tags }
}

export function normalizeTitle(s: string): string {
	return s
		.toLowerCase()
		.replace(/&/g, " and ")
		.replace(/[^a-z0-9]+/g, " ")
		.replace(/\b(?:the|a|an)\b/g, " ")
		.replace(/\s+/g, " ")
		.trim()
}

export function titleKey(item: { title: string; year?: number }): string {
	return normalizeTitle(item.title)
}

/** 0..1 similarity used for imdb -> filename matching. */
export function titleScore(a: string, b: string): number {
	const na = normalizeTitle(a)
	const nb = normalizeTitle(b)
	if (!na || !nb) return 0
	if (na === nb) return 1
	if (na.includes(nb) || nb.includes(na)) return 0.9
	const sa = new Set(na.split(" "))
	const sb = new Set(nb.split(" "))
	let hit = 0
	for (const w of sa) if (sb.has(w)) hit++
	return (2 * hit) / (sa.size + sb.size)
}

export function qualityBadge(item: LibraryItem): string {
	const bits: string[] = []
	if (item.height) bits.push(item.height >= 2160 ? "4K" : `${item.height}p`)
	const interesting = item.tags.filter((t) =>
		/remux|bluray|blu|web|hdr|dv|dolby|atmos|truehd|dts|x265|hevc|av1/i.test(t),
	)
	bits.push(...interesting.slice(0, 3).map((t) => t.toUpperCase()))
	return bits.join(" · ")
}
