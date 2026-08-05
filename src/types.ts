/// <reference types="@cloudflare/workers-types" />

export interface Env {
	CONFIGS: KVNamespace
	CACHE: KVNamespace
	QUOTA: DurableObjectNamespace
	CONFIG_SECRET: string
	ADDON_NAME?: string
	DEFAULT_DAILY_LIMIT_BYTES?: string
	PUBLIC_URL?: string
}

export type Rotation = "least-used" | "round-robin" | "random"

export interface TokenCheck {
	ok: boolean
	at: number
	account?: string
	message?: string
}

export interface TokenEntry {
	/** stable short id derived from the token value */
	id: string
	label: string
	/** the FebBox `ui` cookie value */
	token: string
	dailyLimitBytes: number
	enabled: boolean
	addedAt: number
	check?: TokenCheck
}

export interface ShareEntry {
	key: string
	pwd?: string
	label?: string
	rootId?: string
}

export interface AddonConfig {
	v: 1
	createdAt: number
	updatedAt: number
	tokens: TokenEntry[]
	shares: ShareEntry[]
	rotation: Rotation
	/** true = pipe through the worker and count real bytes */
	proxyStreams: boolean
	/** fraction of a file's size charged to a token in estimate mode */
	estimateFraction: number
	/** shifts the daily reset away from UTC midnight, in minutes */
	resetOffsetMinutes: number
	crawl: { maxFiles: number; maxDepth: number; ttlSeconds: number }
}

export interface LibraryItem {
	fid: string
	shareKey: string
	name: string
	path: string
	size: number
	title: string
	year?: number
	season?: number
	episode?: number
	height?: number
	tags: string[]
}

/** payload embedded in the /dl/ url */
export interface DlPayload {
	s: string
	f: string
	q: string
	sz: number
	n?: string
}
