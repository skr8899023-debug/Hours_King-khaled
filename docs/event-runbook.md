# Event runbook

Written for the person standing at the table, not for the person who built it.

## The day before

```bash
npm install
npm run build
npm run db:migrate:remote          # or :local for a venue machine
npm run event:preflight --strict
```

Fix every **FAIL**. Read every **WARN** — most are QR or URL problems that
only become visible once real visitors start scanning, by which point there is
a queue behind them.

Then run a real race with nobody watching:

```bash
npm run event:smoke -- --riders 4
```

Check the physical setup:

- Display at 1920×1080 or higher, browser full-screen (`F11`), **cursor
  hidden** (it hides itself after 2.5 s of no movement)
- One click or keypress on the display to unlock audio — browsers will not
  play sound before a gesture, and a silent race reads as a broken race
- QR panel readable from where the queue actually stands, not from the desk
- Two or three loaner phones charged, as the fallback for a visitor whose
  phone will not scan

## Opening

```bash
npm run event:start
```

It brings up the gateway and the web server, opens the tunnel if one is
configured, waits until both actually answer, runs the preflight, and prints
the three URLs the day depends on.

Then:

1. **`/host`** → log in → **إنشاء غرفة** (Create room). Note the room code.
2. **`/display?code=<CODE>`** on the venue screen. Full-screen it. Click once.
3. Visitors scan the QR on the display, or type the code at `/join`.

Keep `/leaderboard` on a side screen if you have one — it refreshes itself
every 30 seconds and needs nobody.

## Running heats

The room returns to a lobby by itself 25 seconds after each race, with seats
freed and the QR back up. In steady state you press one button per race:

**ابدأ العد التنازلي** (Start countdown).

A comfortable cycle is roughly three minutes: about 60 seconds of loading and
joining, 80–130 seconds of racing, 25 seconds of podium.

Useful mid-event controls:

| Situation | What to press |
|---|---|
| Queue is too long | **إغلاق الانضمام** — lock joins, run the current field |
| A rider has walked away | **إزالة** on their seat card |
| Somebody's phone died | Their seat is held 45 s; after that, free it and let the next person sit |
| A crowd announcement | Type in **رسالة على الشاشة** → **عرض** |
| Something physical happened | **إيقاف مؤقت** — the clock stops for everyone at the same tick |
| Race needs abandoning | **إعادة السباق** — it asks first if a race is running |
| Race feels stale | **المرحلة التالية** to move to the next region |

## Tournaments

Set the mode to **بطولة** (Tournament) before the first heat. The bracket then
runs itself: heats → semi-finals → final, with cumulative standings. Press
**تقدم البطولة** between rounds.

Ties break on points first, then best time. The bracket is stored in the
Durable Object *and* mirrored to the database, so it survives a restart.

## When something goes wrong

**A rider's phone disconnects mid-race.**
Nothing to do. Their seat is held for 45 seconds and their horse keeps
coasting; the display dims it and says so. If they reconnect, they get their
horse back mid-race. Their result is recorded but marked *unranked* — honest,
but not a record.

**The display goes black or the browser crashes.**
Reload it. The display has no authority over anything; it rejoins and catches
up from the next snapshot. The race carries on without it.

**Nobody can scan the QR.**
The room code is printed next to it in large type and is a complete
substitute — visitors type it at `/join`. If the QR is wrong rather than
unreadable, `VITE_PUBLIC_URL` is pointing somewhere the phones cannot reach.

**A code has been shared beyond the queue.**
**تحديث الرمز** (rotate token). Every outstanding QR stops working
immediately and a fresh one appears.

**The race is stuttering.**
Open **تشخيص الشبكة** on `/host`. `simCostMs` above ~8 ms means the server is
struggling (unusual). High `droppedInputs` or `rateLimited` on one connection
means that phone's network is bad, not the room. On the display, press `D` for
an FPS and quality readout — the renderer steps its own quality down
automatically and will not step back up mid-race.

**The gateway is down.**
`curl <gateway>/readyz`. It names the specific thing that is missing —
signing secret, host password, database schema, Durable Object binding.

**Results are not reaching the leaderboard.**
Almost always the migration. `/readyz` reports `database: false` when the
tables are absent. Run `npm run db:migrate:remote`. Races already run are lost
from the board but were never lost from the screen.

## Closing

1. **تصدير CSV** on `/host` for the last race, if the venue wants the results
2. `/admin` → recent races, to confirm everything persisted
3. Ctrl-C the `event:start` terminal

**Do not clear the leaderboard to "tidy up".** It is irreversible, it requires
typing `RESET`, and the daily board rolls over on its own.

## Accessibility on the day

All of these are on the controller itself, and visitors find them without
help — but it is worth knowing they exist:

- **تباين عالٍ** — high contrast, for a bright hall
- **أزرار كبيرة** — larger buttons
- **اهتزاز** — vibration off
- **English / العربية** — per-visitor language

Jump quality is never signalled by colour alone: every grade has its own glyph
(`★★★`, `↑`, `↓`, `✕`) and its own word. A visitor who cannot distinguish the
colours still gets the full feedback.

A visitor who cannot use a touchscreen can play on a laptop at `/controller`
with the arrow keys and space bar — the same controller page, same inputs.
