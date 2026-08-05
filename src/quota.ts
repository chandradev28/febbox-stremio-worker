import type { Env, Rotation } from "./types"

export interface PickCandidate {
	id: string
	limit: number
}

export interface PickRequest {
	day: string
	need: number
	rotation: Rotation
	candidates: PickCandidate[]
	stickyKey?: string
	stickyTtlMs?: number
}

export interface PickResponse {
	ok: boolean
	tokenId?: string
	used?: number
	limit?: number
	remaining?: number
	sticky?: boolean
	/** true when this call created the sticky binding, i.e. a new playback session */
	stickyCreated?: boolean
	reason?: string
	usage?: Record<string, number>
	cooling?: Record<string, number>
}

const STICKY_DEFAULT_MS = 6 * 60 * 60 * 1000
const COOLDOWN_MS = 10 * 60 * 1000

/**
 * One instance per addon install. Owns:
 *  - per-day, per-token byte counters
 *  - sticky playback -> token bindings
 *  - cooldowns for tokens that just failed
 */
export class QuotaCounter implements DurableObject {
	private storage: DurableObjectStorage

	constructor(state: DurableObjectState, _env: Env) {
		this.storage = state.storage
	}

	async fetch(request: Request): Promise<Response> {
		const url = new URL(request.url)
		try {
			switch (url.pathname) {
				case "/pick":
					return this.reply(await this.pick((await request.json()) as PickRequest))
				case "/add":
					return this.reply(
						await this.add((await request.json()) as { day: string; id: string; bytes: number }),
					)
				case "/penalize":
					return this.reply(
						await this.penalize((await request.json()) as { id: string; ms?: number }),
					)
				case "/release":
					return this.reply(await this.release((await request.json()) as { stickyKey: string }))
				case "/stats":
					return this.reply(await this.stats(url.searchParams.get("day") ?? ""))
				case "/reset":
					return this.reply(await this.reset(url.searchParams.get("day") ?? ""))
				default:
					return new Response("not found", { status: 404 })
			}
		} catch (err) {
			return this.reply({ ok: false, reason: (err as Error).message }, 500)
		}
	}

	private reply(body: unknown, status = 200): Response {
		return new Response(JSON.stringify(body), {
			status,
			headers: { "content-type": "application/json" },
		})
	}

	private usageKey(day: string, id: string): string {
		return `usage:${day}:${id}`
	}

	private async usedFor(day: string, id: string): Promise<number> {
		return (await this.storage.get<number>(this.usageKey(day, id))) ?? 0
	}

	private async coolingUntil(id: string): Promise<number> {
		return (await this.storage.get<number>(`cool:${id}`)) ?? 0
	}

	private async pick(req: PickRequest): Promise<PickResponse> {
		const now = Date.now()
		const candidates = req.candidates ?? []
		if (!candidates.length) return { ok: false, reason: "no-tokens" }

		const usage: Record<string, number> = {}
		const cooling: Record<string, number> = {}
		for (const c of candidates) {
			usage[c.id] = await this.usedFor(req.day, c.id)
			const until = await this.coolingUntil(c.id)
			if (until > now) cooling[c.id] = until
		}

		// 1. honour an existing sticky binding so one playback stays on one account
		if (req.stickyKey) {
			const sticky = await this.storage.get<{ id: string; exp: number }>(`sticky:${req.stickyKey}`)
			if (sticky && sticky.exp > now) {
				const c = candidates.find((x) => x.id === sticky.id)
				// allow a 15% overshoot so a stream in progress is not cut mid-file
				if (c && !cooling[c.id] && usage[c.id] <= c.limit * 1.15) {
					await this.storage.put(`sticky:${req.stickyKey}`, {
						id: c.id,
						exp: now + (req.stickyTtlMs ?? STICKY_DEFAULT_MS),
					})
					return {
						ok: true,
						tokenId: c.id,
						used: usage[c.id],
						limit: c.limit,
						remaining: Math.max(0, c.limit - usage[c.id]),
						sticky: true,
						stickyCreated: false,
						usage,
						cooling,
					}
				}
			}
		}

		// 2. eligible = not cooling and enough headroom for the expected transfer
		const need = Math.max(0, req.need || 0)
		let eligible = candidates.filter((c) => !cooling[c.id] && usage[c.id] + need <= c.limit)
		if (!eligible.length) {
			// relax: anything with any headroom left at all
			eligible = candidates.filter((c) => !cooling[c.id] && usage[c.id] < c.limit)
		}
		if (!eligible.length) {
			return { ok: false, reason: "quota-exhausted", usage, cooling }
		}

		let chosen = eligible[0]
		if (req.rotation === "random") {
			chosen = eligible[Math.floor(Math.random() * eligible.length)]
		} else if (req.rotation === "round-robin") {
			const cursor = ((await this.storage.get<number>("rr")) ?? 0) % eligible.length
			chosen = eligible[cursor]
			await this.storage.put("rr", cursor + 1)
		} else {
			// least-used: largest remaining budget wins, id as a stable tie-break
			chosen = eligible
				.slice()
				.sort(
					(a, b) =>
						b.limit - usage[b.id] - (a.limit - usage[a.id]) || a.id.localeCompare(b.id),
				)[0]
		}

		let stickyCreated = false
		if (req.stickyKey) {
			await this.storage.put(`sticky:${req.stickyKey}`, {
				id: chosen.id,
				exp: now + (req.stickyTtlMs ?? STICKY_DEFAULT_MS),
			})
			stickyCreated = true
		}

		return {
			ok: true,
			tokenId: chosen.id,
			used: usage[chosen.id],
			limit: chosen.limit,
			remaining: Math.max(0, chosen.limit - usage[chosen.id]),
			sticky: Boolean(req.stickyKey),
			stickyCreated,
			usage,
			cooling,
		}
	}

	private async add(body: { day: string; id: string; bytes: number }): Promise<{
		ok: boolean
		used: number
	}> {
		const bytes = Math.max(0, Math.round(body.bytes || 0))
		const key = this.usageKey(body.day, body.id)
		const used = ((await this.storage.get<number>(key)) ?? 0) + bytes
		await this.storage.put(key, used)

		// opportunistic cleanup when the day rolls over
		const lastDay = await this.storage.get<string>("lastDay")
		if (lastDay !== body.day) {
			await this.storage.put("lastDay", body.day)
			const all = await this.storage.list<number>({ prefix: "usage:" })
			const stale: string[] = []
			for (const k of all.keys()) {
				const day = k.split(":")[1]
				if (day && day < body.day && daysBetween(day, body.day) > 3) stale.push(k)
			}
			if (stale.length) await this.storage.delete(stale)
		}
		return { ok: true, used }
	}

	private async penalize(body: { id: string; ms?: number }): Promise<{ ok: boolean; until: number }> {
		const until = Date.now() + (body.ms ?? COOLDOWN_MS)
		await this.storage.put(`cool:${body.id}`, until)
		return { ok: true, until }
	}

	private async release(body: { stickyKey: string }): Promise<{ ok: boolean }> {
		await this.storage.delete(`sticky:${body.stickyKey}`)
		return { ok: true }
	}

	private async stats(day: string): Promise<{
		ok: boolean
		day: string
		usage: Record<string, number>
		cooling: Record<string, number>
	}> {
		const usage: Record<string, number> = {}
		const rows = await this.storage.list<number>({ prefix: `usage:${day}:` })
		for (const [k, v] of rows) usage[k.slice(`usage:${day}:`.length)] = v
		const cooling: Record<string, number> = {}
		const cools = await this.storage.list<number>({ prefix: "cool:" })
		const now = Date.now()
		for (const [k, v] of cools) if (v > now) cooling[k.slice(5)] = v
		return { ok: true, day, usage, cooling }
	}

	private async reset(day: string): Promise<{ ok: boolean; cleared: number }> {
		const prefix = day ? `usage:${day}:` : "usage:"
		const rows = await this.storage.list<number>({ prefix })
		const keys = [...rows.keys()]
		if (keys.length) await this.storage.delete(keys)
		const cools = await this.storage.list<number>({ prefix: "cool:" })
		const coolKeys = [...cools.keys()]
		if (coolKeys.length) await this.storage.delete(coolKeys)
		return { ok: true, cleared: keys.length }
	}
}

function daysBetween(a: string, b: string): number {
	const da = Date.parse(`${a}T00:00:00Z`)
	const db = Date.parse(`${b}T00:00:00Z`)
	if (Number.isNaN(da) || Number.isNaN(db)) return 0
	return Math.abs(db - da) / 86_400_000
}
