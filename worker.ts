/**
 * Worker entry point. Creates rooms, routes sockets to the right Durable
 * Object, and serves the client.
 */

import { isValidCode, makeRoomCode } from './protocol.ts';

export { RoomDurableObject } from './room-do.ts';

export interface Env {
  ROOMS: DurableObjectNamespace;
  ASSETS: Fetcher;
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);

    if (request.method === 'OPTIONS') {
      return new Response(null, { headers: CORS });
    }

    // POST /api/rooms -> { code }
    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      const code = await allocateCode(env);
      if (!code) {
        return Response.json(
          { error: 'Could not find a free room code, try again' },
          { status: 503, headers: CORS },
        );
      }
      return Response.json({ code }, { headers: CORS });
    }

    // GET /api/rooms/:code/ws
    const match = url.pathname.match(/^\/api\/rooms\/([A-Z0-9]{4})\/ws$/);
    if (match) {
      const code = match[1];
      if (!isValidCode(code)) {
        return new Response('Bad room code', { status: 400, headers: CORS });
      }
      if (request.headers.get('Upgrade') !== 'websocket') {
        return new Response('Expected a websocket', { status: 426, headers: CORS });
      }
      // idFromName is deterministic, so the same code always lands on the
      // same object, wherever in the world it was created.
      const id = env.ROOMS.idFromName(code);
      return env.ROOMS.get(id).fetch(request);
    }

    if (url.pathname.startsWith('/api/')) {
      return new Response('Not found', { status: 404, headers: CORS });
    }

    return env.ASSETS.fetch(request);
  },
};

/**
 * Ask candidate rooms whether they're empty. Four characters from a
 * 23-character alphabet is ~280k codes, so collisions are rare, but a pub
 * shouldn't get someone else's game because we couldn't be bothered to check.
 */
async function allocateCode(env: Env, attempts = 6): Promise<string | null> {
  for (let i = 0; i < attempts; i++) {
    const code = makeRoomCode(() => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32);
    const stub = env.ROOMS.get(env.ROOMS.idFromName(code));
    const res = await stub.fetch(`https://room/claim?code=${code}`);
    const body = (await res.json()) as { ok: boolean };
    if (body.ok) return code;
  }
  return null;
}
