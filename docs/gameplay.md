# Gameplay and state diagrams

## Controls

| Action | Phone | Desktop |
|---|---|---|
| Cadence left | LEFT pad | `←` / `A` |
| Cadence right | RIGHT pad | `→` / `D` |
| Jump | JUMP | `Space` |
| Boost | BOOST | `Shift` |
| Rein | REIN (hold) | `↓` / `S` (hold) |

## The cadence model

Alternating taps produce **two independent signals**, and keeping them
separate is what makes the control scheme learnable:

- **Tempo** (`cadenceRate`, taps/sec) — the pace being *asked for*. Maps onto
  the gait ladder.
- **Quality** (`cadenceQuality`, 0–1) — how *evenly* it is being asked. Scales
  how much of that pace the horse delivers.

```
targetSpeed = gaitFor(tempo) × (0.35 + 0.65 × quality) × stagePaceFactor
```

Quality is measured **against the rider's own previous interval**, not against
a speed-derived "correct" tempo.

> This matters more than it sounds. The first version judged each tap against
> an ideal interval derived from the horse's *current speed*. That created a
> deadlock: a standing horse wants a slow beat, so tapping quickly scored
> badly, so the horse never sped up, so a fast beat never became correct. No
> rider could get out of a walk. Measuring consistency instead of conformity
> fixed it.

Consequences that fall out of the model, rather than being special-cased:

- A steady 200 ms beat reaches a gallop.
- Frantic mashing (< 70 ms) asks for maximum pace and delivers about half of
  it — punished, but never stopped.
- Same-foot tapping costs 55% of quality.
- A slow but perfectly even beat gives an efficient trot. Fine at a public
  event; it just will not win.
- Stop tapping and tempo and quality bleed off — the horse coasts down rather
  than stopping dead.

## Horse state machine

```
                    ┌──────┐
                    │ idle │
                    └───┬──┘
                        │ countdown
                    ┌───▼───┐
                    │ ready │
                    └───┬───┘
                        │ GO
      ┌─────────────────▼─────────────────┐
      │   walk → trot → canter → gallop   │◀────────┐
      │        (driven by cadence)        │         │
      └──┬──────────┬──────────┬──────────┘         │
         │ JUMP     │ boost    │ rein               │
    ┌────▼────┐  ┌──▼────┐  ┌──▼───────────┐        │
    │ takeoff │  │ boost │  │ deceleration │        │
    └────┬────┘  └──┬────┘  └──┬───────────┘        │
    ┌────▼─────┐    │          │                    │
    │ airborne │    └──────────┴────────────────────┤
    └────┬─────┘                                    │
         │ y ≤ 0                                    │
    ┌────▼────┐   clean landing                     │
    │ landing ├─────────────────────────────────────┤
    └────┬────┘                                     │
         │ heavy landing / collision / miss         │
    ┌────▼─────┐      ┌──────────┐                  │
    │ stumble  ├─────▶│ recovery ├──────────────────┘
    └──────────┘      └──────────┘
         │
         │ severe collision, elimination modes only
    ┌────▼────┐
    │ defeat  │
    └─────────┘

  finish ──▶ victory (1st) | finish (others)
```

**A missed obstacle never ends a race** outside explicit elimination modes. It
costs a stumble and real time — which is punishment enough at a public event,
where a rider whose race ends thirty seconds in just walks away.

## Jump quality

The takeoff window is measured in **metres before the obstacle**, and the
ideal point scales with speed:

```
idealDistance ≈ v × impulse / GRAVITY − span/2
```

| Grade | Error from ideal | Effect |
|---|---|---|
| `PERFECT` | ≤ 0.45 m | Momentum ×1.035, +6 energy, slow-motion cue, combo +1 |
| `GREAT` | ≤ 1.05 m | Momentum preserved, combo +1 |
| `GOOD` | ≤ 1.9 m | Momentum ×0.975, combo +1 |
| `EARLY` | > ideal | Momentum ×0.9, heavy landing, combo broken |
| `LATE` | < ideal | Momentum ×0.88, heavy landing, combo broken |
| `MISSED` | no takeoff, or the arc clipped | Stumble, momentum ×0.55, combo broken |
| `REJECTED` | airborne, cooling down, or stumbling | Nothing happens |

The window is **fixed in metres while speed spends metres faster**, so the
same 50 ms reaction delay grades `PERFECT` at 8 m/s and `GREAT` at 20 m/s.
That is the skill curve — it emerges from the geometry rather than being an
artificial difficulty knob.

Holding **rein** widens the window by 35%: the skill move for tight
combinations, paid for in speed.

### Why the horse does not fly

- One takeoff per airborne phase (`MAX_AIRBORNE_JUMPS = 1`), enforced in the
  simulation, not in the UI.
- A jump while airborne returns `REJECTED`.
- 8-tick cooldown stops button-mashing.
- The takeoff impulse is **derived from the obstacle and the approach**, then
  clamped to what a horse's legs can produce. An approach needing more than
  that produces a real arc that clips — an impossible jump genuinely fails
  rather than being silently corrected.

A point-mass model is harsh on a slow horse, so two corrections restore what a
real horse does: the body **spans** part of the obstacle at the apex
(`HORSE_BODY_SPAN_M`), and the legs **tuck** (`JUMP_CLIP_TOLERANCE_M`).
Without them, only a galloping horse could clear anything.

## Energy

```
drain  = 5.5/s × effort            where effort = (v − canter) / (gallop − canter)
       + 18/s while boosting
       + climbEnergyCost × slope   (uphill)
regen  = 6.5/s when coasting below ~12.75 m/s
       + 11.5/s while reining
       + 6 per perfect jump
```

Holding a **canter costs nothing**; holding a gallop has a price. That single
choice is the stamina game — push now and pay on the climb, or sit at a
canter and keep something for the final stretch. Below 8 energy the horse
cannot hold a gallop whatever the rider does.

## Stage mechanics

| Stage | Mechanic | What it actually changes |
|---|---|---|
| **Taif** | Elevation | Climbs drain stamina, descents return it as speed |
| **Jeddah** | Crosswind | A gust that varies along the course shifts the takeoff window; wet track cuts traction to 0.78 |
| **Riyadh** | Speed gates | Pass a gate above 13 m/s for +1.6 m/s and a combo; boost cooldown ×0.8. Fastest and tightest stage |
| **AlUla** | Branching | Press **Boost** in the offer window to commit to the short line: faster progress, 1.7× obstacle density |
| **Asir** | Low traction | Traction 0.7 — heavy landings can slip; fog thickens in one section |
| **Eastern** | Mixed surface | Soft sand adds 2.2 m/s² drag against firm track |
| **Championship** | Blend | Elevation, gates, sand, one branch and a light crosswind |

A shortcut is modelled as **faster progress along the shared distance axis**,
never as a teleport — the horse is on a physically shorter path, and it never
jumps position on screen.

## Combo and score

Clean grades (`GOOD` and better) and gate passes build a combo, capped at ×8.
Multiplier is `1 + combo × 0.25`, applied to distance, jump and gate score.
Any miss, collision or off-window takeoff resets it to zero.

## Race flow

```
lobby ──(host: start_countdown)──▶ countdown (4 s) ──▶ racing
  ▲                                                      │
  │                                        first finish  │
  │                                              ┌───────▼────────┐
  │                                              │ 45 s grace for │
  │                                              │ the rest       │
  │                                              └───────┬────────┘
  └────────── 25 s podium ◀── results ◀─────────────────┘
```

Riders may find their rhythm **during the countdown** — the horses are held at
the line, so it is a legitimate rolling start and never a launch. The client
predicts the countdown with the *same* function the server runs
(`stepCountdownRacer`); when it ran the full simulation instead, the local
horse crept off the line and every race opened with a visible snap back.

A winner does not freeze the race. The rest of the field gets **45 seconds**
to cross, then remaining places are recorded so the podium is always complete.

Anyone still running when the grace expires is *placed* but did not complete
the course, so their result is recorded **unranked** rather than as a time.
The 45 s figure comes from watching an eight-rider field rather than from a
round number: at 20 s, five of eight riders were cut off, and a race where
most of the field "did not finish" is a bad result for a public event.
