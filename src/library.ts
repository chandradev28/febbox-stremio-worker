import { listShare } from "./febbox"
import { isVideo, normalizeTitle, parseName, titleScore } from "./matcher"
import type { AddonConfig, Env, LibraryItem, ShareEntry } from "./types"

const INDEX_VERSION = "v1"
const PAGE_SIZE = 100
const MAX_PAGES_PER_FOLDER = 40

function indexKey(configId: string, shareKey: string): string {
	return `idx:${INDEX_VERSION}:${configId}:${shareKey}`
}

function toItem(args: {
	shareKey: string
	fid: string
	name: string
	size: number
	path: string
}): LibraryItem {
	const parsed = parseName(args.name)
	return {
		fid: args.fid,
		shareKey: args.shareKey,
		name: args.name,
		path: args.path,
		size: args.size,
		title: parsed.title,
		year: parsed.year,
		season: parsed.season,
		episode: parsed.episode,
		height: parsed.height,
		tags: parsed.tags,
	}
}

/**
 * Breadth-first walk of a share. Bounded by crawl.maxFiles / crawl.maxDepth so a
 * 600 TB share cannot blow up a worker invocation.
 */
async function crawlShare(cfg: AddonConfig, share: ShareEntry): Promise<LibraryItem[]> {
	const items: LibraryItem[] = []
	const queue: Array<{ id: string; path: string; depth: number }> = [
		{ id: share.rootId ?? "0", path: "", depth: 0 },
	]
	const seen = new Set<string>([share.rootId ?? "0"])

	while (queue.length && items.length < cfg.crawl.maxFiles) {
		const node = queue.shift()!
		for (let page = 1; page <= MAX_PAGES_PER_FOLDER; page++) {
			let batch
			try {
				batch = await listShare({
					shareKey: share.key,
					pwd: share.pwd,
					parentId: node.id,
					page,
					pageSize: PAGE_SIZE,
				})
			} catch {
				break
			}
			if (!batch.length) break

			for (const f of batch) {
				if (f.isDir) {
					if (node.depth + 1 <= cfg.crawl.maxDepth && !seen.has(f.fid)) {
						seen.add(f.fid)
						queue.push({
							id: f.fid,
							path: node.path ? `${node.path}/${f.name}` : f.name,
							depth: node.depth + 1,
						})
					}
				} else if (isVideo(f.name) && items.length < cfg.crawl.maxFiles) {
					items.push(
						toItem({
							shareKey: share.key,
							fid: f.fid,
							name: f.name,
							size: f.size,
							path: node.path,
						}),
					)
				}
			}
			if (batch.length < PAGE_SIZE) break
		}
	}
	return items
}

export async function getShareIndex(
	env: Env,
	cfg: AddonConfig,
	configId: string,
	share: ShareEntry,
): Promise<LibraryItem[]> {
	const key = indexKey(configId, share.key)
	const cached = (await env.CACHE.get(key, "json")) as LibraryItem[] | null
	if (cached?.length) return cached

	const items = await crawlShare(cfg, share)
	if (items.length) {
		await env.CACHE.put(key, JSON.stringify(items), {
			expirationTtl: Math.max(60, cfg.crawl.ttlSeconds),
		})
	}
	return items
}

export async function getLibrary(
	env: Env,
	cfg: AddonConfig,
	configId: string,
): Promise<LibraryItem[]> {
	const all: LibraryItem[] = []
	for (const share of cfg.shares) {
		all.push(...(await getShareIndex(env, cfg, configId, share)))
	}
	return all
}

export async function invalidateIndex(
	env: Env,
	cfg: AddonConfig,
	configId: string,
): Promise<number> {
	let n = 0
	for (const share of cfg.shares) {
		await env.CACHE.delete(indexKey(configId, share.key))
		n++
	}
	return n
}

/** Folder names usually carry the show title when filenames are just SxxExx. */
export function pathSegments(item: LibraryItem): string[] {
	return item.path
		.split("/")
		.map((s) => s.trim())
		.filter((s) => s && !/^(?:season|series|s)\s*\d+$/i.test(s))
}

export function displayTitle(item: LibraryItem): string {
	if (item.title && item.title.replace(/[^a-z0-9]/gi, "").length >= 3) return item.title
	const segs = pathSegments(item)
	if (segs.length) return parseName(segs[segs.length - 1]).title || segs[segs.length - 1]
	return item.name.replace(/\.[a-z0-9]{2,4}$/i, "")
}

export function bestTitleScore(item: LibraryItem, name: string): number {
	let best = titleScore(item.title, name)
	for (const seg of pathSegments(item)) {
		best = Math.max(best, titleScore(parseName(seg).title || seg, name))
	}
	return best
}

export function isEpisode(item: LibraryItem): boolean {
	return item.episode !== undefined
}

export interface SeriesGroup {
	key: string
	title: string
	year?: number
	shareKey: string
	items: LibraryItem[]
}

export function groupSeries(items: LibraryItem[]): SeriesGroup[] {
	const map = new Map<string, SeriesGroup>()
	for (const item of items) {
		if (!isEpisode(item)) continue
		const title = displayTitle(item)
		const key = normalizeTitle(title)
		if (!key) continue
		const existing = map.get(key)
		if (existing) {
			existing.items.push(item)
			if (!existing.year && item.year) existing.year = item.year
		} else {
			map.set(key, { key, title, year: item.year, shareKey: item.shareKey, items: [item] })
		}
	}
	for (const g of map.values()) {
		g.items.sort((a, b) => (a.season ?? 0) - (b.season ?? 0) || (a.episode ?? 0) - (b.episode ?? 0))
	}
	return [...map.values()].sort((a, b) => a.title.localeCompare(b.title))
}

export function movies(items: LibraryItem[]): LibraryItem[] {
	return items
		.filter((i) => !isEpisode(i))
		.sort((a, b) => displayTitle(a).localeCompare(displayTitle(b)))
}

export function searchItems<T extends { title: string }>(rows: T[], query: string): T[] {
	const q = normalizeTitle(query)
	if (!q) return rows
	return rows
		.map((r) => ({ r, s: titleScore(r.title, query) }))
		.filter((x) => x.s >= 0.45 || normalizeTitle(x.r.title).includes(q))
		.sort((a, b) => b.s - a.s)
		.map((x) => x.r)
}

/** Find files for an imdb id, optionally narrowed to one episode. */
export function findForTitle(
	items: LibraryItem[],
	name: string,
	year: number | undefined,
	season?: number,
	episode?: number,
): LibraryItem[] {
	const wantEpisode = season !== undefined && episode !== undefined
	const scored = items
		.filter((item) => {
			if (wantEpisode) {
				if (item.episode !== episode) return false
				if ((item.season ?? 1) !== season) return false
			} else if (isEpisode(item)) {
				return false
			}
			return true
		})
		.map((item) => ({ item, score: bestTitleScore(item, name) }))
		.filter((x) => {
			if (x.score < 0.6) return false
			if (!wantEpisode && year && x.item.year && Math.abs(x.item.year - year) > 1) return false
			return true
		})
		.sort((a, b) => b.score - a.score || (b.item.height ?? 0) - (a.item.height ?? 0) || b.item.size - a.item.size)
	return scored.map((x) => x.item)
}
