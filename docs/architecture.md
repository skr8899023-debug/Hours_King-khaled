# Architecture

## The one rule

**Clients send intentions. Servers send facts.**

There is no message a client can send that carries a position, a speed, a
score, a jump result or a race time. The only thing a controller is allowed to
say is *"the rider pressed jump, and I think it was around tick 4120"* — and
even that tick number is a hint the server is free to clamp.

Everything that decides an outcome is computed in one place: the `RaceRoom`
Durable Object. If you find yourself adding a client message with a result in
it, the feature belongs on the server instead.

## Shape

```
┌─────────────────┐   WebSocket    ┌──────────────────────────────────────┐
│  /controller    │───────────────▶│                                      │
│  (phone)        │◀───────────────│   RaceRoom (Durable Object)          │
└─────────────────┘   snapshots    │                                      │
                                   │   • 60 Hz authoritative simulation   │
┌─────────────────┐                │   • seats, ready state, reconnect    │
│  /display       │───────────────▶│   • input validation & rate limiting │
│  (venue screen) │◀───────────────│   • tournament bracket               │
└─────────────────┘                │   • result validation                │
                                   │                                      │
┌─────────────────┐                └───────────────┬──────────────────────┘
│  /host          │───────────────▶                │
│  (operator)     │◀───────────────                │ D1
└─────────────────┘                                ▼
                                   ┌──────────────────────────────────────┐
┌─────────────────┐   HTTP         │  races · results · tournaments       │
│  /leaderboard   │───────────────▶│  ghosts · operator_log               │
│  /join /admin   │                └──────────────────────────────────────┘
└─────────────────┘
        │
        └──────────▶ Gateway Worker (routing, auth, leaderboard reads)
```

## Packages

| Package | What it owns |
|---|---|
| `@riders/shared` | The simulation, the course generator, the wire protocol, stage data, tournament logic, result validation. Imported by **both** the server and the client — this is what makes prediction possible. |
| `@riders/server` | The gateway Worker (routing, operator auth, leaderboard reads) and the `RaceRoom` Durable Object (everything authoritative). |
| `@riders/client` | Six front-ends built as separate entry points: display, controller, join, host, leaderboard, admin. |
| `@riders/tools` | `event:preflight`, `event:start`, and the end-to-end smoke race. |

## Why a Durable Object per room

A race needs a single, consistent, in-memory 60 Hz simulation with sub-frame
input ordering. A Durable Object gives exactly that: one instance, one thread,
no coordination. The room code *is* the object name (`idFromName`), so any
client that knows the code reaches the same instance with no lookup table.

The object deliberately uses the **standard WebSocket API rather than
hibernation**. A race room is either running a simulation or holding a lobby a
display is watching live, so it is never idle long enough for hibernation to
pay for itself, and hibernating would mean serialising the whole simulation
state on every eviction.

### What survives an eviction, and what does not

| State | Durable? | Why |
|---|---|---|
| Room config (code, stage, mode, seat count) | Yes | An operator should not have to rebuild a room. |
| Seats and their occupants | Yes | Riders keep their seat across a blip. |
| Tournament bracket | Yes (also mirrored to D1) | Losing a bracket mid-event is unrecoverable. |
| **A race in flight** | **No** | Deliberate. A race resumed from a serialised snapshot would be subtly wrong — inputs in flight are lost, timing is broken. An honest reset beats a quietly incorrect race. |

## The simulation

Fixed step, 60 Hz, in `packages/shared/src/simulation.ts`. Rules for anything
added to that file:

- no `Math.random` — use the seeded `Rng`
- no `Date.now` / `performance.now` — tick numbers only
- no iteration over unordered collections — racers are stepped in **seat
  order** so floating-point results never depend on map insertion order

These are what make the same code produce the same race on the server, in the
client's prediction, and in a replay six months later.

### The tick loop, and a trap worth knowing about

The Workers runtime **freezes `Date.now()` between I/O operations**. Inside a
purely computational timer callback the clock does not advance at all.

The first version of this loop used a wall-clock accumulator (`steps =
elapsed / TICK_MS`), which measured an elapsed time of roughly zero and ran
the race at about **3 ticks per second instead of 60**. Races took twenty
minutes of wall time and never finished.

The loop now simulates a **fixed batch of 3 ticks per timer fire** at 50 ms
intervals, which produces 60 Hz without consulting the clock at all. The wall
clock is still read, but only to *catch up* when it has genuinely advanced —
never to establish the baseline. An accurate clock corrects timer drift; a
frozen one costs nothing.

Catch-up is capped at 12 ticks. A longer stall re-anchors the clock and
records the deficit rather than fast-forwarding the race past everyone's
inputs.

## Prediction and reconciliation

The client runs the **same simulation** on the local horse, fed the same
intents, scheduled the same way the server schedules them. Divergence
therefore comes only from inputs the server clamped, dropped or rate-limited
— small and occasional.

That is why a bounded positional correction is enough and a full rollback of
every derived field is not needed:

| Error | Response |
|---|---|
| < 6 cm | ignored — below the resolution of anything visible |
| 6 cm – 6 m | simulation snaps to the authoritative value; the difference becomes a **render-only offset** that decays ~16% per frame |
| > 6 m | hard snap, pending inputs cleared. A stall, a reconnect, or a rejected burst — too far gone to hide |

**The horse never teleports and the numbers are never wrong.** The correction
lives in the render position only; the simulation is always on the server's
value the moment a snapshot arrives.

Remote horses are interpolated 110 ms in the past so there is always a sample
either side of the render time. A late snapshot extrapolates for at most two
frames — a horse guessing its own future for half a second looks worse than
one that pauses.

## Fairness

Every racer in a match gets the same seed, and the course is a **pure function
of `(stageId, seed)`**. There is no per-player roll anywhere in course
generation, and the one stochastic gameplay outcome (a slip on a heavy landing
on low-traction ground) draws from a seeded generator consumed in a fixed
order, so it replays identically.

Cosmetics — horse skin, region badge — touch nothing the simulation reads.

The `fairness` section of `npm run event:preflight` verifies this by
generating every stage twice and comparing, and the smoke race verifies it
over the wire by comparing the course every client actually received.

## Result validation

Every row that reaches a leaderboard passes `validateResult` first. The checks
are **physical, not statistical**: a run is rejected when it describes
something the simulation cannot produce, never because it merely looks
unusual. A genuinely excellent rider must never be thrown out.

Three outcomes, and the distinction matters:

- `validated` — eligible for the board
- `rejected` — arithmetically or physically impossible
- `unranked` — honest but not comparable (different sim version, a run
  interrupted by a disconnect, an idle timeout, an unranked mode, or a rider
  placed by the grace period without crossing the line)

That last case is worth spelling out, because getting it wrong is an
accusation rather than a mistake. Every check reasons from the full stage
length, so a rider force-finished part-way has an apparent average speed
*above* their real top speed — which reads as arithmetically impossible. The
simulation therefore records whether the line was actually crossed
(`RacerState.completed`), and a rider who did not cross is unranked, never
rejected. There is a regression test named after exactly this.

Rejected and unranked rows are still **stored**, so an operator auditing an
event finds an explanation rather than a gap.

## Where the seams are

- **Horse model** — `HorseModel` in `render/horse.ts` is procedural so the
  project ships with no binary asset to license or version. A GLB can be
  dropped in behind the same interface without touching the animation code.
- **Audio** — synthesised via Web Audio rather than streamed samples, so an
  offline exhibition build has no media bundle to lose and the first race of
  the day never waits on a download.
- **Stages** — pure data in `stages.ts`. A new region is a new object, not new
  code.
