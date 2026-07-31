<div align="center">

# فرسان المملكة
### Riders of the Kingdom

**تسابق عبر أرض المملكة، أتقن القفزة، واعتلِ منصة الأبطال**

*Race across the Kingdom, master the jump, take the podium*

</div>

---

A real-time multiplayer Arabian horse racing game for Saudi public events,
exhibitions, festivals and museum installations. A venue screen runs the race;
visitors join by scanning a QR code and ride from their phones.

Everything that decides a race — speed, stamina, takeoff timing, collisions,
finish order, race time — is computed on an authoritative server. Clients send
button presses and nothing else.

## Quick start

```bash
npm install
cp .env.example .env                    # fill in the three secrets
npm run build --workspace @riders/shared
npm run db:migrate:local                # required, or results are silently lost
npm run dev
```

Open `http://127.0.0.1:5173/host`, create a room, then put
`http://127.0.0.1:5173/display?code=<CODE>` on a screen.

Verify the whole stack without a browser:

```bash
npm run event:preflight    # 34 PASS/WARN/FAIL checks
npm run test               # 127 unit tests
npm run test:e2e           # drives a real 3-rider race end to end
```

## Commands

| Command | What it does |
|---|---|
| `npm run dev` | Gateway on `:8787`, web on `:5173` |
| `npm run build` | Build all packages |
| `npm run test` | Unit tests (simulation, protocol, tournament, validation, auth, rate limiting) |
| `npm run test:e2e` | Full multiplayer race against a running gateway |
| `npm run typecheck` | Strict TypeScript across every package |
| `npm run event:start` | One-command venue startup, with readiness waits and preflight |
| `npm run event:preflight` | PASS/WARN/FAIL readiness report |
| `npm run event:smoke` | End-to-end smoke race (`-- --riders 6 --stage alula`) |
| `npm run db:migrate:local` / `:remote` | Apply D1 migrations |
| `npm run deploy` | Build and deploy the gateway |

## Routes

| Route | Who uses it |
|---|---|
| `/display` | The venue screen. 3D race, QR panel, live board, podium |
| `/join` | QR landing. Name, horse, region → hands off to the controller |
| `/controller` | The phone. **52 kB, no Three.js** — interactive in well under 2 s |
| `/host` | Operator console. Rooms, stages, seats, race control, diagnostics, CSV export |
| `/leaderboard` | Public rankings. Server-validated results only |
| `/admin` | Health, recent races, and the one destructive operation |
| `/healthz` `/readyz` | Liveness and readiness |

## The Saudi Tour

Seven stages, each with its own skyline, weather, terrain, obstacle family and
one signature mechanic:

| Stage | Region | Mechanic |
|---|---|---|
| **مرتفعات الطائف** Taif Mountain Run | Taif | Climbs cost stamina, descents return it as speed |
| **انطلاقة جدة** Jeddah Red Sea Dash | Jeddah | Crosswind shifts the takeoff window; wet track |
| **سباق الرياض الليلي** Riyadh Night Sprint | Riyadh | Speed gates, tightest windows, boost management |
| **تحدي وادي العلا** AlUla Canyon Challenge | AlUla | Safe long line vs. risky short line |
| **درب غيوم عسير** Asir Cloud Trail | Asir | Low traction, slippery landings, visibility drops |
| **سباق الساحل الشرقي** Eastern Coast Run | Eastern Province | Soft sand against firm track |
| **بطولة المملكة** Kingdom Championship | Kingdom-wide | A curated blend, ending at the grand finish gate |

Seven game modes: live race, tournament, time trial, ghost race, team relay,
endless journey, spectator challenge.

## How it works

```
phone ──intents──▶  RaceRoom (Durable Object)  ──snapshots──▶  display
                    60 Hz authoritative sim                     phone
                    input validation                            host
                    seats · tournament · results
                              │
                              ▼  D1
                    races · results · tournaments
```

- **Server authority.** No client message carries a position, speed, score,
  jump result or race time. The input validator rebuilds every intent rather
  than passing it through, so a claimed result cannot reach the simulation
  even by accident.
- **Prediction without teleporting.** The client runs the same deterministic
  simulation for its own horse. Errors under 6 m are blended away over a few
  frames in the *render position only* — the simulation is on the server's
  value the moment a snapshot arrives.
- **Fairness by construction.** The course is a pure function of
  `(stage, seed)`. Every racer in a match gets the same seed, so the same
  obstacles, terrain and conditions. Cosmetics touch nothing the simulation
  reads. Both the preflight and the smoke race verify this.
- **Nobody flies.** One takeoff per airborne phase, enforced in the
  simulation. The takeoff impulse is derived from the obstacle and the
  approach, then clamped to what a horse's legs can produce — an impossible
  approach genuinely fails rather than being silently corrected.

## Deliberate choices

**The controller ships no 3D code.** It runs on whatever phone a visitor is
holding, on venue wifi, in front of a queue. Its whole bundle is 52 kB and its
one job is to answer *"how close is the next obstacle?"* well enough that a
rider can watch the big screen instead of their phone. The preflight fails the
build if Three.js ever appears in its import graph.

**No binary assets.** The horse is procedural geometry and the audio is
synthesised with the Web Audio API. An exhibition machine can be redeployed by
someone who cannot re-upload a media bundle, the first race of the day never
waits on a download, and there is nothing to lose. A GLB can be dropped in
behind the same interface later.

**A missed obstacle costs time, not the race.** Outside explicit elimination
modes, missing a jump is a stumble. At a public event, a rider whose race ends
thirty seconds in just walks away.

**Skill shows without punishing beginners.** Out-of-rhythm tapping still moves
the horse forward and still finishes the course — it just will not win. The
gap between a good rider and a poor one on the same course is roughly 80s
vs. 130s.

## Accessibility

Arabic RTL primary with English LTR throughout. High contrast, reduced motion
(respecting the OS preference by default), large controls, vibration toggle,
sound captions, and full keyboard control.

Jump quality is never communicated by colour alone — every grade carries its
own glyph and its own word.

## Documentation

| Document | Contents |
|---|---|
| [`docs/architecture.md`](docs/architecture.md) | System design, prediction and reconciliation, why a Durable Object, the frozen-clock trap |
| [`docs/protocol.md`](docs/protocol.md) | Every message, input validation, tokens, connection lifecycle |
| [`docs/gameplay.md`](docs/gameplay.md) | Cadence model, state diagrams, jump grading, energy, stage mechanics |
| [`docs/deployment.md`](docs/deployment.md) | Local, Cloudflare, tunnel, LAN and offline exhibition |
| [`docs/event-runbook.md`](docs/event-runbook.md) | Written for the operator at the table on the day |

## Stack

TypeScript · Vite · Three.js · Cloudflare Workers · Durable Objects · D1 ·
Vitest
