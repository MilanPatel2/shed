# Shed

Play Shed at a pub table, everyone on their own phone. No app store, no
deck. One person starts a table and reads out a four-letter code.

## Layout

```
shed.ts             game engine — pure logic, no networking, no rendering
protocol.ts        wire format, shared by server and client
room-core.ts       room logic — messages in, messages out, no Cloudflare
room-do.ts         Durable Object: sockets, storage, alarms
worker.ts          entry point: room creation and socket routing
client/            React PWA
```

The engine and the room logic are both deliberately free of infrastructure,
which is why the whole test suite runs in plain Node in about a second.

## Running it

```bash
npm install                  # server
npm test                     # 73 tests, no framework
npm run typecheck

cd client && npm install
npm run dev                  # vite on :5173, proxies /api to :8787
```

In another terminal, `npx wrangler dev` runs the worker on :8787.

## Deploying

```bash
cd client && npm run build   # writes ../dist
npx wrangler deploy
```

You need a Cloudflare account with Durable Objects enabled. The `[[migrations]]`
block in `wrangler.toml` uses SQLite-backed objects, which is the cheap tier.

## How it fits together

The server owns the game. Each client is sent a filtered view built by
`viewFor()` containing only what that player may see — never the raw state.
Face-down cards are hidden from their own owner too.

That view includes the list of moves the server considers legal, and the client
renders exactly that list. There is not one rule of Shed in the client, so
changing a house rule needs no client change.

Moves are attributed to a seat by the socket they arrived on. There is no
player id in the move protocol, so a client cannot act for anyone else.

## House rules

`DEFAULT_RULES` in `shed.ts` holds every toggle. The host sets them in the
lobby before dealing. To add a new one, add the flag there, then handle it in
`effectiveTopRank` or `canPlayRank` — both marked `RULE HOOK` — and add a line
to `RULE_COPY` in `client/src/Lobby.tsx` to give it a name and a description.

## Things worth knowing

Seats survive a lost connection. The token in `localStorage` reclaims the seat,
and the client reconnects on tab focus and on the network returning, not just
on a socket close — iOS Safari frequently kills a backgrounded socket without
firing one.

If the player whose turn it is has been gone 45 seconds, the server plays a
deliberately unambitious move for them so the table isn't stuck. Tune
`AUTOPLAY_GRACE_MS` once you've played a few rounds.

Room codes have no vowels, so a code can never spell anything you'd rather not
read out, and no 0/O, 1/I/L, 5/S or 2/Z, because someone will be reading them
aloud over noise.
