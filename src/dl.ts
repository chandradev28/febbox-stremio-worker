import { FEBBOX_BASE, UA, getQualityLinks, type QualityLink } from "./febbox"
import { addUsage, penalizeToken, pickToken, poolStats, releaseSticky } from "./pool"
import type { AddonConfig, DlPayload, Env } from "./types"
import { CORS_HEADERS, humanBytes, sha256Hex } from "./util"

const FLUSH_EVERY = 64 * 1024 * 1024
const MAX_TOKEN_ATTEMPTS = 3

function chooseLink(links: QualityLink[], want: string): QualityLink | undefined {
	if (!links.length) return undefined
	if (want === "org" || want === "auto" || !want) return links[0]
	const target = Number(want)
	if (!Number.isFinite(target)) return links[0]
	// best link at or below the requested height, otherwise the smallest available
	const atOrBelow = links.filter((l) => (l.height ?? 0) <= target && (l.height ?? 0) > 0)
	if (atOrBelow.length) return atOrBelow[0]
	return links[links.length - 1]
}

function plain(status: number, message: string): Response {
	return new Response(message, {
		status,
		headers: { "content-type": "text/plain; charset=utf-8", ...CORS_HEADERS },
	})
}

/**
 * Playback endpoint. This is the only place a FebBox token is spent, which is
 * exactly why token selection happens here and not when the stream list is built.
 */
export async function handleDl(args: {
	request: Request
	env: Env
	ctx: ExecutionContext
	cfg: AddonConfig
	configId: string
	payload: DlPayload
}): Promise<Response> {
	const { request, env, ctx, cfg, configId, payload } = args

	const expectedBytes =
		(payload.sz > 0 ? payload.sz : 2 * 1024 ** 3) * (cfg.proxyStreams ? 1 : cfg.estimateFraction)

	const clientFingerprint = await sha256Hex(
		`${request.headers.get("cf-connecting-ip") ?? ""}|${request.headers.get("user-agent") ?? ""}`,
		10,
	)
	const stickyKey = `${payload.f}:${payload.q}:${clientFingerprint}`

	const tried: string[] = []
	let lastReason = "unknown"

	for (let attempt = 0; attempt < MAX_TOKEN_ATTEMPTS; attempt++) {
		const picked = await pickToken(env, configId, cfg, {
			expectedBytes,
			stickyKey: attempt === 0 ? stickyKey : undefined,
			exclude: tried,
		})

		if (!picked.ok) {
			lastReason = picked.pick.reason ?? "no-token"
			break
		}

		const { entry, pick } = picked
		tried.push(entry.id)

		let links: QualityLink[] = []
		try {
			links = await getQualityLinks({
				fid: payload.f,
				shareKey: payload.s,
				token: entry.token,
			})
		} catch (err) {
			lastReason = `febbox error: ${(err as Error).message}`
		}

		const link = chooseLink(links, payload.q)
		if (!link) {
			// this account could not produce a link: cool it down and try the next one
			lastReason = lastReason === "unknown" ? "no-link-from-token" : lastReason
			ctx.waitUntil(penalizeToken(env, configId, entry.id, 5 * 60_000))
			ctx.waitUntil(releaseSticky(env, configId, stickyKey))
			continue
		}

		// ---- exact accounting: pipe through the worker and count real bytes ----
		if (cfg.proxyStreams) {
			const fwd = new Headers()
			for (const h of ["range", "if-range", "accept", "accept-encoding"]) {
				const v = request.headers.get(h)
				if (v) fwd.set(h, v)
			}
			fwd.set("user-agent", UA)
			fwd.set("referer", `${FEBBOX_BASE}/`)

			const upstream = await fetch(link.url, {
				method: request.method === "HEAD" ? "HEAD" : "GET",
				headers: fwd,
				redirect: "follow",
			})

			if (upstream.status === 401 || upstream.status === 403 || upstream.status === 429) {
				lastReason = `upstream ${upstream.status}`
				ctx.waitUntil(penalizeToken(env, configId, entry.id))
				ctx.waitUntil(releaseSticky(env, configId, stickyKey))
				continue
			}

			const headers = new Headers(upstream.headers)
			headers.set("accept-ranges", "bytes")
			headers.delete("set-cookie")
			for (const [k, v] of Object.entries(CORS_HEADERS)) headers.set(k, v)
			headers.set("x-febbox-token", entry.label)

			if (!upstream.body || request.method === "HEAD") {
				return new Response(null, { status: upstream.status, headers })
			}

			let pending = 0
			const counter = new TransformStream<Uint8Array, Uint8Array>({
				transform(chunk, controller) {
					controller.enqueue(chunk)
					pending += chunk.byteLength
					if (pending >= FLUSH_EVERY) {
						const delta = pending
						pending = 0
						ctx.waitUntil(addUsage(env, configId, cfg, entry.id, delta))
					}
				},
				flush() {
					if (pending > 0) {
						const delta = pending
						pending = 0
						return addUsage(env, configId, cfg, entry.id, delta)
					}
				},
			})

			return new Response(upstream.body.pipeThrough(counter), {
				status: upstream.status,
				headers,
			})
		}

		// ---- estimate accounting: hand the CDN link straight to the player ----
		// charge the file once per playback session (when the sticky binding is new)
		if (pick.stickyCreated) {
			ctx.waitUntil(addUsage(env, configId, cfg, entry.id, expectedBytes))
		}
		return new Response(null, {
			status: 302,
			headers: {
				location: link.url,
				"cache-control": "no-store",
				"x-febbox-token": entry.label,
				"x-febbox-quality": link.label,
				...CORS_HEADERS,
			},
		})
	}

	if (lastReason === "quota-exhausted") {
		const stats = await poolStats(env, configId, cfg)
		return plain(
			503,
			`FebBox pool exhausted for today.\n${humanBytes(stats.totalUsed)} of ${humanBytes(
				stats.totalLimit,
			)} used across ${stats.tokens.length} tokens.\nAdd another token or wait for the daily reset.`,
		)
	}
	return plain(502, `Could not get a playable link from FebBox (${lastReason}).`)
}
