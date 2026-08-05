# FebBox Stremio Addon (Cloudflare Workers)

A self-hosted Stremio addon that streams video files from **FebBox** shares, built for
Cloudflare Workers. Its main feature is a **multi-token pool**: you add several FebBox `ui`
cookies, each one carries its own ~10 GB/day allowance, and the worker routes every playback
to the token with the most headroom left. 5 tokens x 10 GB = ~50 GB/day.

> **Use responsibly.** Only stream files you actually have the right to access. Pooling
> several accounts to exceed a per-account daily allowance may breach FebBox's terms of
> service; that is on you, not on this code.

---

## What it does

| Feature | Detail |
| --- | --- |
| Multi-token pool | Unlimited tokens, each with its own daily byte budget |
| Test before adding | The configure page validates every token/share against FebBox before you can save |
| Quota-aware rotation | Default `least-used`: always picks the token with the largest remaining daily budget |
| Sticky sessions | One playback stays on one token, so seeking never splits a file across accounts |
| Automatic failover | A token that errors or 429s gets a cooldown and is skipped |
| Two accounting modes | `estimate` (302 redirect, zero worker bandwidth) or `exact` (proxy + real byte counting) |
| Library browsing | Catalogs + search over your FebBox share tree, movies and series |
| IMDb matching | `tt…` ids are resolved through Cinemeta and matched to files by title/year/SxxEyy |
| Live usage dashboard | `/c/<id>/stats` shows per-token bytes used today |

---

## Deploy

```bash
git clone https://github.com/chandradev28/febbox-stremio-worker
cd febbox-stremio-worker
npm install

# 1. create the two KV namespaces and paste the ids into wrangler.toml
npx wrangler kv namespace create CONFIGS
npx wrangler kv namespace create CACHE

# 2. set the secret used to encrypt stored tokens at rest
npx wrangler secret put CONFIG_SECRET     # any long random string

# 3. ship it
npx wrangler deploy
```

Then open `https://<your-worker>.workers.dev/configure`.

Local dev: `npx wrangler dev` (put `CONFIG_SECRET=dev-secret` in a `.dev.vars` file).

CI: add `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` repo secrets and every push to
`main` deploys automatically.

---

## Getting a FebBox `ui` token

1. Log into <https://www.febbox.com> in a browser.
2. DevTools → Application → Cookies → `https://www.febbox.com`.
3. Copy the value of the **`ui`** cookie.
4. Repeat in a different browser profile / incognito for each additional account.

Each account has its own daily download allowance, which is exactly what the pool exploits.

---

## Configure page flow

1. Paste a token → press **Test**. The worker calls FebBox with that cookie and reports the
   account it belongs to. Untested/failing tokens are blocked from being saved.
2. Paste your share link (`https://www.febbox.com/share/xxxxxxxx`) → **Test**. It reports how
   many entries the share root contains.
3. Pick a rotation strategy and accounting mode.
4. **Save** → you get an install URL plus a `stremio://` deep link.

Tokens are AES-GCM encrypted with `CONFIG_SECRET` before being written to KV, and the install
URL only contains a random 22-char install id — no secrets in the URL.

---

## Rotation strategies

- **`least-used` (recommended, default)** — sorts eligible tokens by remaining daily budget and
  takes the largest. Fills every account evenly and degrades gracefully when one is exhausted.
- **`round-robin`** — strict cycle through eligible tokens.
- **`random`** — uniform random pick among eligible tokens.

Eligibility = enabled, not in cooldown, and `usedToday + expectedBytes <= dailyLimitBytes`.
When every token is over budget the addon returns a single "quota exhausted" entry in Stremio
instead of a broken stream.

### Accounting modes

- **estimate** (`proxyStreams: false`) — Stremio gets a `302` to the real FebBox CDN link.
  Fastest, no worker bandwidth cost, but usage is *estimated* by charging the file size (times
  `estimateFraction`) once per playback session.
- **exact** (`proxyStreams: true`) — the stream is piped through the worker, bytes are counted
  as they flow and flushed to the counter every 64 MB. Precise, supports `Range` requests, but
  all traffic goes through Cloudflare.

Counters reset daily; `resetOffsetMinutes` lets you align the reset with FebBox's own reset
time instead of UTC midnight (e.g. `330` for IST).

---

## Endpoints

| Route | Purpose |
| --- | --- |
| `GET /configure` | setup UI |
| `GET /c/:id/configure` | edit an existing install |
| `POST /api/test-token` | validate a `ui` cookie |
| `POST /api/test-share` | validate a share key |
| `POST /api/config` | save config, returns install id |
| `GET /c/:id/manifest.json` | Stremio manifest |
| `GET /c/:id/catalog/:type/:catalogId.json` | catalogs + search |
| `GET /c/:id/meta/:type/:id.json` | metadata |
| `GET /c/:id/stream/:type/:id.json` | stream list |
| `GET /c/:id/dl/:payload/:sig` | token pick + redirect/proxy |
| `GET /c/:id/stats` | usage dashboard (JSON: `/c/:id/api/stats`) |
| `GET /c/:id/api/reindex` | drop the cached share index |
| `GET /c/:id/api/debug?path=…` | raw FebBox response, for endpoint spelunking |

---

## If FebBox changes its API

Every FebBox HTTP call lives in **`src/febbox.ts`** and the paths are collected at the top in
`ENDPOINTS`. The parsers accept both JSON and HTML shapes and fall back to scraping the player
page. If something breaks, hit `/c/:id/api/debug?path=/console/video_quality_list&fid=…` to see
exactly what FebBox returns and adjust that one file.

## Layout

```
src/
  index.ts     router + CORS + entrypoint (exports the Durable Object)
  types.ts     shared types
  util.ts      crypto seal/open, base64url, HMAC, day keys, helpers
  febbox.ts    all FebBox HTTP access (endpoints, parsers, token test)
  quota.ts     QuotaCounter Durable Object: usage, sticky sessions, cooldowns
  pool.ts      token selection / usage recording client for the DO
  matcher.ts   filename parsing (title, year, SxxEyy, resolution, tags)
  library.ts   share crawler, KV-cached index, search, imdb matching
  cinemeta.ts  imdb id -> title/year lookup
  stremio.ts   manifest, catalog, meta, stream handlers
  dl.ts        playback endpoint: pick token, redirect or proxy, count bytes
  ui.ts        configure page (vanilla HTML/JS) and stats page
```

## License

MIT
