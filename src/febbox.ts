/**
 * Every FebBox HTTP call lives here. FebBox is not a documented API: responses
 * are sometimes JSON, sometimes an HTML fragment. Each helper therefore tries
 * the JSON shape first and falls back to scraping.
 *
 * If FebBox changes something, this is the only file you need to touch.
 * Use `/c/<id>/api/debug?path=...` on your deployed worker to inspect raw output.
 */

export const FEBBOX_BASE = "https://www.febbox.com"

export const ENDPOINTS = {
	/** public listing of a share folder */
	shareList: "/file/file_share_list",
	/** listing of the logged-in account's own drive */
	myList: "/console/file_list",
	/** per-quality direct links for one video file (needs the `ui` cookie) */
	qualityList: "/console/video_quality_list",
	/** html player page, used as a fallback link source */
	player: "/file/player",
	/** account info, used by the token tester */
	userInfo: "/console/user_info",
	userInfoAlt: "/user/info",
} as const

export const UA =
	"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"

export interface FebFile {
	fid: string
	name: string
	size: number
	isDir: boolean
	ext?: string
	thumb?: string
}

export interface QualityLink {
	label: string
	url: string
	size?: number
	height?: number
}

export interface FebFetchOptions {
	token?: string
	query?: Record<string, string | number | undefined>
	form?: Record<string, string | number | undefined>
	method?: "GET" | "POST"
	referer?: string
	signal?: AbortSignal
}

export async function febFetch(path: string, opts: FebFetchOptions = {}): Promise<Response> {
	const url = new URL(path, FEBBOX_BASE)
	for (const [k, v] of Object.entries(opts.query ?? {})) {
		if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v))
	}

	const headers: Record<string, string> = {
		"user-agent": UA,
		accept: "application/json, text/javascript, text/html, */*; q=0.01",
		"accept-language": "en-US,en;q=0.9",
		"x-requested-with": "XMLHttpRequest",
		referer: opts.referer ?? `${FEBBOX_BASE}/`,
	}
	if (opts.token) headers.cookie = `ui=${opts.token}`

	let body: string | undefined
	if (opts.form) {
		const fd = new URLSearchParams()
		for (const [k, v] of Object.entries(opts.form)) {
			if (v !== undefined && v !== null) fd.set(k, String(v))
		}
		body = fd.toString()
		headers["content-type"] = "application/x-www-form-urlencoded; charset=UTF-8"
	}

	return fetch(url.toString(), {
		method: opts.method ?? (body ? "POST" : "GET"),
		headers,
		body,
		redirect: "follow",
		signal: opts.signal,
	})
}

function looseJson(text: string): any {
	try {
		return JSON.parse(text)
	} catch {
		const start = text.indexOf("{")
		const end = text.lastIndexOf("}")
		if (start >= 0 && end > start) {
			try {
				return JSON.parse(text.slice(start, end + 1))
			} catch {
				/* ignore */
			}
		}
		return null
	}
}

function pickArray(payload: any): any[] {
	if (!payload) return []
	if (Array.isArray(payload)) return payload
	const candidates = [
		payload?.data?.file_list,
		payload?.data?.list,
		payload?.data?.files,
		payload?.data?.rows,
		payload?.file_list,
		payload?.list,
		payload?.files,
		payload?.data,
	]
	for (const c of candidates) if (Array.isArray(c)) return c
	return []
}

export function normalizeFile(raw: any): FebFile | null {
	const fid = String(raw?.fid ?? raw?.file_id ?? raw?.id ?? "")
	const name = String(raw?.file_name ?? raw?.name ?? raw?.title ?? "")
	if (!fid || !name) return null
	const isDir =
		raw?.is_dir === 1 ||
		raw?.is_dir === true ||
		raw?.is_dir === "1" ||
		raw?.type === "dir" ||
		raw?.type === "folder" ||
		raw?.file_type === "folder" ||
		(raw?.ext === "" && Number(raw?.file_size ?? 0) === 0 && raw?.oss_fid === undefined)
	return {
		fid,
		name,
		size: Number(raw?.file_size ?? raw?.size ?? raw?.filesize ?? 0) || 0,
		isDir: Boolean(isDir),
		ext: raw?.ext ? String(raw.ext).toLowerCase() : undefined,
		thumb: raw?.thumb ?? raw?.thumb_small ?? raw?.thumbnail ?? undefined,
	}
}

export interface ListShareArgs {
	shareKey: string
	pwd?: string
	parentId?: string
	page?: number
	pageSize?: number
	token?: string
}

export async function listShare(args: ListShareArgs): Promise<FebFile[]> {
	const res = await febFetch(ENDPOINTS.shareList, {
		token: args.token,
		referer: `${FEBBOX_BASE}/share/${args.shareKey}`,
		query: {
			share_key: args.shareKey,
			pwd: args.pwd ?? "",
			parent_id: args.parentId ?? "0",
			is_share: 1,
			page: args.page ?? 1,
			pageSize: args.pageSize ?? 100,
		},
	})
	const text = await res.text()
	const payload = looseJson(text)
	const rows = pickArray(payload)
	const files: FebFile[] = []
	for (const row of rows) {
		const f = normalizeFile(row)
		if (f) files.push(f)
	}
	return files
}

export async function listMine(args: {
	token: string
	parentId?: string
	page?: number
	pageSize?: number
}): Promise<FebFile[]> {
	const res = await febFetch(ENDPOINTS.myList, {
		token: args.token,
		query: {
			parent_id: args.parentId ?? "0",
			page: args.page ?? 1,
			pageSize: args.pageSize ?? 100,
		},
	})
	const payload = looseJson(await res.text())
	const out: FebFile[] = []
	for (const row of pickArray(payload)) {
		const f = normalizeFile(row)
		if (f) out.push(f)
	}
	return out
}

const SIZE_RE = /([\d.]+)\s*(TB|GB|MB|KB|B)/i

function parseHumanSize(s: string | undefined): number | undefined {
	if (!s) return undefined
	const m = s.match(SIZE_RE)
	if (!m) return undefined
	const mult: Record<string, number> = {
		B: 1,
		KB: 1024,
		MB: 1024 ** 2,
		GB: 1024 ** 3,
		TB: 1024 ** 4,
	}
	return Math.round(Number(m[1]) * (mult[m[2].toUpperCase()] ?? 1))
}

export function heightFromLabel(label: string): number | undefined {
	const m = label.match(/(\d{3,4})\s*[pP]/)
	if (m) return Number(m[1])
	if (/4k|2160/i.test(label)) return 2160
	if (/original|\borg\b/i.test(label)) return 9999
	return undefined
}

/** Pull direct media links out of a JSON payload or an HTML fragment. */
export function extractQualityLinks(text: string): QualityLink[] {
	const out: QualityLink[] = []
	const seen = new Set<string>()

	const push = (url: string, label: string, size?: number) => {
		const clean = url.replace(/\\\//g, "/").replace(/&amp;/g, "&").trim()
		if (!/^https?:\/\//i.test(clean)) return
		if (seen.has(clean)) return
		seen.add(clean)
		const finalLabel = label?.trim() || "Original"
		out.push({ url: clean, label: finalLabel, size, height: heightFromLabel(finalLabel) })
	}

	// 1. JSON shapes: { data: [{ file: url, label: "1080P" }] } / { downloads: [...] }
	const payload = looseJson(text)
	if (payload) {
		const rows = pickArray(payload)
		for (const row of rows) {
			const url = row?.file ?? row?.url ?? row?.download_url ?? row?.link ?? row?.src
			if (typeof url === "string") {
				push(
					url,
					String(row?.label ?? row?.quality ?? row?.real_quality ?? row?.name ?? "Original"),
					Number(row?.size ?? row?.file_size ?? 0) || parseHumanSize(row?.size_text),
				)
			}
		}
		if (out.length) return sortLinks(out)
	}

	// 2. HTML fragment: <div class="file_quality" data-url="..." data-quality="1080P">
	const blockRe =
		/(?:data-url|data-href|href)\s*=\s*["']([^"']+)["'][^>]*>(?:\s*)([\s\S]{0,160}?)(?:<\/a>|<\/div>)/gi
	let m: RegExpExecArray | null
	while ((m = blockRe.exec(text))) {
		const url = m[1]
		if (!/^https?:\/\//i.test(url)) continue
		const inner = m[2].replace(/<[^>]+>/g, " ").replace(/\s+/g, " ")
		const qm = inner.match(/(\d{3,4}\s*[pP]|4K|ORG(?:INAL)?|Original)/i)
		push(url, qm ? qm[1] : inner.slice(0, 24), parseHumanSize(inner))
	}
	if (out.length) return sortLinks(out)

	// 3. player page: var sources = [{file:"...",label:"ORG"}]
	const srcRe = /["']?file["']?\s*:\s*["']([^"']+)["'](?:[^}]*?["']?label["']?\s*:\s*["']([^"']*)["'])?/gi
	while ((m = srcRe.exec(text))) push(m[1], m[2] ?? "Original")
	if (out.length) return sortLinks(out)

	// 4. last resort: any media-looking absolute url
	const anyRe = /https?:\/\/[^\s"'<>\\]+\.(?:mp4|mkv|m3u8|webm|avi|mov|ts)(?:\?[^\s"'<>\\]*)?/gi
	while ((m = anyRe.exec(text))) push(m[0], "Original")
	return sortLinks(out)
}

function sortLinks(links: QualityLink[]): QualityLink[] {
	return links.sort((a, b) => (b.height ?? 0) - (a.height ?? 0) || (b.size ?? 0) - (a.size ?? 0))
}

export async function getQualityLinks(args: {
	fid: string
	shareKey?: string
	token: string
}): Promise<QualityLink[]> {
	// primary: authenticated quality list, this is the call that consumes the
	// account's daily allowance and therefore the one we rotate tokens for
	const res = await febFetch(ENDPOINTS.qualityList, {
		token: args.token,
		referer: args.shareKey ? `${FEBBOX_BASE}/share/${args.shareKey}` : `${FEBBOX_BASE}/console`,
		query: { fid: args.fid, share_key: args.shareKey },
	})
	if (res.ok) {
		const links = extractQualityLinks(await res.text())
		if (links.length) return links
	}

	// fallback: the share player page
	if (args.shareKey) {
		const alt = await febFetch(ENDPOINTS.player, {
			token: args.token,
			referer: `${FEBBOX_BASE}/share/${args.shareKey}`,
			query: { fid: args.fid, share_key: args.shareKey },
		})
		if (alt.ok) return extractQualityLinks(await alt.text())
	}
	return []
}

export interface TokenTestResult {
	ok: boolean
	account?: string
	message: string
	status?: number
}

function looksLoggedOut(text: string): boolean {
	return /(please\s*log\s*in|not\s*logged\s*in|login_required|\u8bf7\u5148\u767b\u5f55|\u672a\u767b\u5f55|"code"\s*:\s*-?(?:1|401|403))/i.test(
		text,
	)
}

/** Validate a `ui` cookie before it is allowed into the pool. */
export async function testToken(token: string): Promise<TokenTestResult> {
	const trimmed = token.trim()
	if (!trimmed) return { ok: false, message: "Empty token" }
	if (trimmed.length < 8) return { ok: false, message: "That does not look like a `ui` cookie" }

	for (const path of [ENDPOINTS.userInfo, ENDPOINTS.userInfoAlt]) {
		try {
			const res = await febFetch(path, { token: trimmed })
			const text = await res.text()
			if (!res.ok) continue
			if (looksLoggedOut(text)) {
				return { ok: false, status: res.status, message: "Token rejected by FebBox (expired or invalid)" }
			}
			const payload = looseJson(text)
			const data = payload?.data ?? payload
			const account =
				data?.email ?? data?.user_email ?? data?.nickname ?? data?.name ?? data?.username
			if (account) {
				return { ok: true, account: String(account), message: "Token is live", status: res.status }
			}
			if (payload && (payload.code === 1 || payload.code === 200 || payload.status === 1)) {
				return { ok: true, message: "Token is live", status: res.status }
			}
		} catch {
			/* try the next probe */
		}
	}

	// fallback probe: can this cookie list its own drive?
	try {
		const res = await febFetch(ENDPOINTS.myList, {
			token: trimmed,
			query: { parent_id: 0, page: 1, pageSize: 1 },
		})
		const text = await res.text()
		if (res.ok && !looksLoggedOut(text)) {
			const payload = looseJson(text)
			if (payload && (Array.isArray(pickArray(payload)) || payload.code === 1)) {
				return { ok: true, message: "Token is live (verified via file list)", status: res.status }
			}
		}
		return {
			ok: false,
			status: res.status,
			message: looksLoggedOut(text)
				? "Token rejected by FebBox (expired or invalid)"
				: `Unexpected response from FebBox (HTTP ${res.status})`,
		}
	} catch (err) {
		return { ok: false, message: `Could not reach FebBox: ${(err as Error).message}` }
	}
}

export async function testShare(args: {
	shareKey: string
	pwd?: string
	token?: string
}): Promise<{ ok: boolean; count: number; sample: string[]; message: string }> {
	try {
		const files = await listShare({ ...args, pageSize: 20 })
		if (!files.length) {
			return {
				ok: false,
				count: 0,
				sample: [],
				message: "Share root is empty, needs a password, or the key is wrong",
			}
		}
		return {
			ok: true,
			count: files.length,
			sample: files.slice(0, 5).map((f) => (f.isDir ? `${f.name}/` : f.name)),
			message: `Share reachable, ${files.length}+ entries in the root`,
		}
	} catch (err) {
		return { ok: false, count: 0, sample: [], message: `Failed: ${(err as Error).message}` }
	}
}

/** Extract a share key from a full febbox share url, or pass through a bare key. */
export function parseShareKey(input: string): string {
	const trimmed = input.trim()
	if (!trimmed) return ""
	const m = trimmed.match(/\/share\/([A-Za-z0-9_-]+)/)
	if (m) return m[1]
	try {
		const u = new URL(trimmed)
		const q = u.searchParams.get("share_key")
		if (q) return q
		const seg = u.pathname.split("/").filter(Boolean).pop()
		if (seg) return seg
	} catch {
		/* not a url */
	}
	return trimmed.replace(/^\/+|\/+$/g, "")
}
