# Deployment

## Local development

```bash
npm install
cp .env.example .env          # then edit it — see "Secrets" below
npm run build --workspace @riders/shared
npm run db:migrate:local      # required: without it every race result is lost
npm run dev                   # gateway on :8787, web on :5173
```

Then open, in this order:

1. `http://127.0.0.1:5173/host` — log in, create a room, note the code
2. `http://127.0.0.1:5173/display?code=<CODE>` — the big screen
3. `http://127.0.0.1:5173/join?code=<CODE>` — a player

Verify the whole stack without touching a browser:

```bash
npm run event:preflight       # 34 checks, PASS/WARN/FAIL
npm run test:e2e              # drives a real 3-rider race end to end
```

> **The migration step is not optional.** A D1 database with no schema answers
> `SELECT 1` perfectly happily, which is why `/readyz` checks for the actual
> tables. Skip the migration and every race runs fine, shows a podium, and
> silently persists nothing.

## Secrets

Three secrets exist. **None of them belongs in `wrangler.toml`** — the
preflight fails the build if one is found there.

| Secret | Purpose |
|---|---|
| `ROOM_SIGNING_SECRET` | Signs join, reconnect and host tokens. Generate with `openssl rand -hex 32`. |
| `HOST_PASSWORD` | Operator login at `/host`. |
| `ADMIN_PASSWORD` | Admin login at `/admin`. Must differ from the host password in production. |

```bash
cd packages/server
wrangler secret put ROOM_SIGNING_SECRET
wrangler secret put HOST_PASSWORD
wrangler secret put ADMIN_PASSWORD
```

The Worker **refuses to start** without a signing secret of at least 16
characters. A fallback default would make every token in production forgeable,
so there isn't one.

## Cloudflare deployment

### 1. Database

```bash
cd packages/server
wrangler d1 create riders-db
# paste the returned database_id into wrangler.toml (both [[d1_databases]] blocks)
npm run db:migrate:remote
```

### 2. Gateway Worker

```bash
npm run build
npm run deploy                # wrangler deploy
```

The `[[migrations]]` block in `wrangler.toml` registers the `RaceRoom` Durable
Object class. It only needs to run once.

### 3. Front-end

Any static host. On Cloudflare Pages:

```bash
npm run build --workspace @riders/client
npx wrangler pages deploy packages/client/dist --project-name riders
```

`public/_redirects` maps the extensionless URLs (`/display`, `/controller`, …)
to their HTML files with a **200**, not a 301 — a redirect would rewrite the
QR target in the visitor's browser history.

On other hosts, add the equivalent rewrites. Preflight detects this: it
reports a WARN when `/display` 404s but `/display.html` works.

### 4. Configuration

Set these in `wrangler.toml` `[vars]` and in the front-end build environment:

```
ALLOWED_ORIGINS = "https://riders.example.sa"
PUBLIC_URL      = "https://riders.example.sa"
VITE_GATEWAY_URL = "https://gateway.riders.example.sa"
VITE_PUBLIC_URL  = "https://riders.example.sa"
```

`VITE_PUBLIC_URL` is **what the QR code encodes**. Getting it wrong is the
single most common event-day failure: a localhost QR scans perfectly on the
operator's laptop and fails on every visitor phone. Preflight warns about it
loudly for exactly that reason.

## Venue deployment options

### Public hosting (recommended)

Worker + Pages as above. Visitors use their own mobile data or venue wifi.
Nothing on-site to fail.

### Cloudflare Named Tunnel

For a venue machine with no inbound access:

```bash
cloudflared tunnel create riders-event
cloudflared tunnel route dns riders-event riders.example.sa
# set CLOUDFLARE_TUNNEL_NAME=riders-event in .env
npm run event:start           # starts the tunnel alongside everything else
```

### LAN

Run the gateway and web server on the venue machine, put visitors on the same
wifi, and set both URLs to the machine's LAN IP:

```
VITE_GATEWAY_URL=http://192.168.1.50:8787
VITE_PUBLIC_URL=http://192.168.1.50:5173
ALLOWED_ORIGINS=http://192.168.1.50:5173
```

Plain HTTP over LAN works, but iOS restricts vibration outside a secure
context — preflight warns. A LAN certificate removes the warning.

### Offline exhibition

The build has **no external host references** — no CDN, no web fonts, no
remote assets. Audio is synthesised rather than streamed and the horse is
procedural geometry, so there is no media bundle to lose. Preflight has an
`offline` section that scans the built output and fails if an external host
appears.

Build once, copy `packages/client/dist` and the Worker to the machine, and it
runs with the network cable out.

## Scaling

One Durable Object per room, one room per screen. Rooms are independent and
place no load on each other, so scaling is a matter of how many screens are
running. A single room is 8 racers + a display + a host + spectators, and the
simulation costs well under 1 ms per 50 ms batch.

The leaderboard is the only shared read path. It is indexed on
`(validation, …)` for every query it serves, since all of them filter on
validation first.

## Monitoring

- `GET /healthz` — liveness. Answers as long as the Worker is up.
- `GET /readyz` — readiness. Checks secrets, the database **schema**, and the
  Durable Object binding. Returns 503 when not ready. This is the one to point
  an uptime monitor at.
- `wrangler tail` — live logs.
- `/host` → **تشخيص الشبكة** (network diagnostics) — per-connection ping,
  dropped inputs, rate-limit hits and simulation cost for a live room.
- `/admin` — system health and recent races.
