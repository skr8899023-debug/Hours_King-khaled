# Networking protocol

Transport: one WebSocket per client to `/ws?code=<ROOM CODE>`.
Encoding: JSON text frames. Current version: **`PROTOCOL_VERSION = 3`**.

A client whose `protocolVersion` does not match is refused with
`bad_protocol` and closed with code `1002`. This is deliberate: a stale tab
left open across a deploy would otherwise desync silently.

Frames larger than 4 KB are rejected. Binary frames are rejected outright —
refusing them keeps the parser surface to exactly one format.

---

## Client → Server

### `hello`

Always the first message. A connection that has not said hello within 10
seconds is closed.

```jsonc
{
  "t": "hello",
  "protocolVersion": 3,
  "role": "racer",          // racer | spectator | display | host
  "code": "K7M2Q",
  "joinToken": "…",         // required for a racer seat, single-use
  "reconnectToken": "…",    // optional, reclaims a held seat
  "hostToken": "…",         // required for role: host
  "name": "فارس",
  "horseSkin": "kuhaylan",  // cosmetic only
  "region": "riyadh",
  "locale": "ar",
  "seat": 3                 // a request, not a command
}
```

Names are sanitised server-side: length-bounded, whitespace collapsed, and
**control characters and bidirectional override marks stripped** — those can
be used to make one rider's name render as another's on a public screen.

### `input`

The only message that affects a race.

```jsonc
{
  "t": "input",
  "intents": [
    { "seq": 4192, "tick": 3312, "kind": "cadence_left" },
    { "seq": 4193, "tick": 3318, "kind": "jump" }
  ]
}
```

`kind` is one of: `cadence_left`, `cadence_right`, `jump`, `boost_start`,
`boost_end`, `rein_start`, `rein_end`. Maximum 24 intents per message.

The validator **rebuilds** each intent rather than passing the object through,
so extra fields a client attaches (`grade`, `x`, `score`) cannot reach the
simulation even by accident. There is a test for exactly this.

### Other client messages

| Message | Purpose |
|---|---|
| `ready` | `{ "t": "ready", "ready": true }` — lobby ready state |
| `ping` | `{ "t": "ping", "id": 7, "sent": 1699…, "rtt": 42 }` — liveness. The optional `rtt` is the client's own measurement, shown on the operator panel and used for nothing else; malformed values are dropped rather than failing the heartbeat |
| `leave` | Clean disconnect |
| `spectator_vote` | `{ "pollId", "option" }` — one vote per connection |
| `host` | `{ "t": "host", "command": { … } }` — requires an authenticated host session |

---

## Server → Client

| Message | When | Contains |
|---|---|---|
| `welcome` | After a successful hello | `playerId`, `seat`, `room`, **the full course**, `reconnectToken`, server tick and time |
| `room` | Lobby changes | Seats, ready flags, spectator count, operator message |
| `phase` | Phase transitions | `lobby` → `countdown` → `racing` → `results` |
| `snap` | 20 Hz during a race | Compact per-racer state (see below) |
| `events` | Batched with snapshots | Takeoffs, landings, collisions, checkpoints, finishes |
| `results` | Race end | Full per-rider results, highlights, tournament snapshot |
| `pong` | Reply to `ping` | Echoed id, server time, server tick |
| `poll` | Spectator poll open/close | Question, options, live vote counts |
| `diagnostics` | Host request | Per-connection ping, dropped inputs, sim cost |
| `error` | Rejection | Code plus **bilingual** message text |
| `kicked` | Removed by an operator | Bilingual reason |

### Snapshot

Keys are short because this is the only message sent 20 times a second.

```jsonc
{
  "t": "snap",
  "s": {
    "tick": 3320,
    "phase": "racing",
    "countdownTicks": 0,
    "t": 1699123456789,      // server wall clock, for skew estimation only
    "racers": [
      {
        "id": "p_9f2c…",
        "st": 3,              // seat — drives lane, marker colour, card colour
        "x": 412.55,          // metres along the track
        "v": 15.21,           // m/s
        "y": 0.00,            // height above the track
        "e": 62.4,            // energy
        "s": 5,               // HorseState index into HORSE_STATE_ORDER
        "c": 3,               // combo
        "sc": 8420,           // score
        "cp": 2,              // checkpoint index
        "p": 1,               // live position, 1-based
        "ack": 4193,          // last input sequence consumed — drives reconciliation
        "on": true,           // connected
        "fp": 0               // finish position, 0 while racing
      }
    ]
  }
}
```

Positions are rounded to the centimetre — below the resolution of anything the
renderer or the rules can distinguish, and it roughly halves the payload.

The server wall clock is for **display alignment only**. It never feeds the
simulation, which is driven entirely by tick numbers.

---

## Input validation

Every intent passes through `InputGate` before it can reach the simulation.
The checks run in this order, and each has a reason:

1. **Replay** — a `seq` already seen is dropped. Sequence numbers are consumed
   exactly once.
2. **Regressive** — a `seq` more than 256 below the high-water mark is a
   replayed or reordered batch from a dead connection, not a live input.
3. **Rate limit** — token bucket, 25/s sustained with a 40 burst. Rejected
   inputs are dropped *before* being remembered, so a flood cannot be used to
   exhaust the room's replay memory.
4. **Staleness** — an intent timestamped more than 30 ticks (500 ms) behind
   the server has missed its moment. Applying it would rewrite a past the
   other racers have already seen.
5. **Scheduling** — surviving intents land on a tick the **server** picks:

   ```
   scheduledTick = clamp(clientTick, serverTick + 1, serverTick + 6)
   ```

   Never a tick already simulated, never more than 6 ticks (100 ms) ahead. A
   client claiming to be far in the future is clamped, not trusted — lying
   about your tick buys you nothing.

The replay window is bounded at 256 entries, so memory is constant regardless
of how long an event runs or how hard a connection is hammered.

---

## Tokens

All three are HMAC-SHA256 signed payloads. None contains a secret.

| Token | Lifetime | Scope | Notes |
|---|---|---|---|
| **join** | 10 min | One room | **Single use.** The room burns the nonce on the first seat it buys. This is what a QR code carries. `GET /api/rooms/:code/public-token` mints one without operator auth, but only for a room that is public *and* open — that is what makes a room code read aloud a complete join path, and what keeps an unattended display's QR from lapsing. |
| **reconnect** | 30 min | One room, one player, one seat | Issued in `welcome`. Reclaims a held seat. |
| **host / admin** | 12 h | All rooms | Issued by `/api/host/login`. Kept in `sessionStorage`, never in a URL, never in the DOM, never in a QR. |

A photographed QR is worth at most one seat that was already being offered to
the queue. `rotate_join_token` invalidates every outstanding code — the
recovery path when a code has been shared beyond the queue.

---

## Connection lifecycle

```
connect → hello → welcome → [ready] → countdown → racing → results
                     ↑                                        │
                     └──────────── reconnect ─────────────────┘
```

- **Heartbeat**: clients ping every 2 s. A connection silent for 12 s is
  dropped. *(A test harness that forgets to ping gets disconnected mid-race —
  this is how it is supposed to behave.)*
- **Reconnect backoff**: 400 ms → 900 → 1800 → 3000 → 5000 → 8000, capped.
  Short first steps because a venue wifi blip is brief.
- **Seat hold**: a dropped racer's seat is held for 45 s. A dropped phone at
  an event is normal and the rider should get their horse back.
- **Replaced connections**: reconnecting evicts any older socket on the same
  seat, so two sockets can never feed one horse.
- **Unsent inputs are dropped, not replayed.** A stale intent arriving after a
  reconnect would be a lie about when the rider acted — and the server's
  staleness check would reject it anyway.

## Error codes

`bad_protocol`, `bad_message`, `room_full`, `room_closed`, `joins_locked`,
`invalid_token`, `invalid_name`, `not_authorised`, `rate_limited`,
`seat_taken`, `race_in_progress`, `internal`.

Every code carries both Arabic and English text, because the message is shown
to a visitor, not written to a log.
