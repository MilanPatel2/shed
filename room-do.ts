/**
 * The Durable Object. One instance per room code, and nothing more than a
 * shell around RoomCore: sockets in, sockets out, state on disk.
 *
 * Uses the WebSocket Hibernation API, so a room with five locked phones
 * sitting in five pockets costs nothing while nobody is playing.
 */

import { RoomCore, emptyRoom, type RoomState } from './room-core.ts';

const STORAGE_KEY = 'room';

interface Attachment {
  connId: string;
}

export class RoomDurableObject implements DurableObject {
  private core!: RoomCore;
  private ctx: DurableObjectState;

  constructor(ctx: DurableObjectState, _env: unknown) {
    this.ctx = ctx;
    this.ctx.blockConcurrencyWhile(async () => {
      const saved = await this.ctx.storage.get<RoomState>(STORAGE_KEY);
      const room = saved ?? emptyRoom('????');
      this.core = new RoomCore(room, {
        now: () => Date.now(),
        random: () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32,
        newId: () => crypto.randomUUID(),
      });
      this.reconcile();
    });
  }

  /**
   * After hibernation or eviction, the seats may still point at sockets that
   * no longer exist. Trust the live socket list, not what was on disk.
   */
  private reconcile(): void {
    const live = new Set(
      this.ctx.getWebSockets().map((ws) => this.attachmentOf(ws)?.connId).filter(Boolean),
    );
    let changed = false;
    for (const seat of this.core.room.seats) {
      if (seat.connId && !live.has(seat.connId)) {
        seat.connId = null;
        seat.disconnectedAt ??= Date.now();
        changed = true;
      }
    }
    if (changed) void this.persist();
    // A turn may have run out while we were asleep.
    void this.scheduleAlarm();
  }

  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    // Called by the worker when handing out a fresh code.
    if (url.pathname.endsWith('/claim')) {
      const code = url.searchParams.get('code') ?? '????';
      const taken = this.core.room.seats.length > 0;
      if (!taken) {
        this.core.room.code = code;
        await this.persist();
      }
      return Response.json({ ok: !taken, code: this.core.room.code });
    }

    if (request.headers.get('Upgrade') !== 'websocket') {
      return new Response('Expected a websocket', { status: 426 });
    }

    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair) as [WebSocket, WebSocket];
    const connId = crypto.randomUUID();

    // The tag lets us find this socket again after the DO wakes up.
    this.ctx.acceptWebSocket(server, [connId]);
    server.serializeAttachment({ connId } satisfies Attachment);

    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws: WebSocket, raw: string | ArrayBuffer): Promise<void> {
    const connId = this.attachmentOf(ws)?.connId;
    if (!connId) return void ws.close(1011, 'Lost track of this connection');

    if (typeof raw !== 'string' || raw.length > 8192) {
      return this.send(ws, { t: 'error', message: 'Bad frame' });
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      return this.send(ws, { t: 'error', message: 'Bad JSON' });
    }

    const out = this.core.handle(connId, parsed);
    this.deliver(out);

    // Heartbeats don't change anything, and with a table of phones pinging
    // every fifteen seconds they'd otherwise be most of our storage traffic.
    if ((parsed as { t?: string })?.t === 'ping') return;

    await this.persist();
    await this.scheduleAlarm();
  }

  async webSocketClose(ws: WebSocket): Promise<void> {
    const connId = this.attachmentOf(ws)?.connId;
    if (!connId) return;
    this.deliver(this.core.disconnect(connId));
    await this.persist();
    await this.scheduleAlarm();
  }

  async webSocketError(ws: WebSocket): Promise<void> {
    await this.webSocketClose(ws);
  }

  async alarm(): Promise<void> {
    const { out, nextAlarmMs } = this.core.tick();
    this.deliver(out);
    await this.persist();
    if (nextAlarmMs !== null) {
      await this.ctx.storage.setAlarm(Date.now() + nextAlarmMs);
    }
  }

  // -------------------------------------------------------------------------

  private attachmentOf(ws: WebSocket): Attachment | null {
    try {
      return (ws.deserializeAttachment() as Attachment) ?? null;
    } catch {
      return null;
    }
  }

  private deliver(out: { conn: string; msg: unknown }[]): void {
    if (out.length === 0) return;
    const sockets = new Map<string, WebSocket>();
    for (const ws of this.ctx.getWebSockets()) {
      const id = this.attachmentOf(ws)?.connId;
      if (id) sockets.set(id, ws);
    }
    for (const { conn, msg } of out) {
      const ws = sockets.get(conn);
      if (ws) this.send(ws, msg);
    }
  }

  private send(ws: WebSocket, msg: unknown): void {
    try {
      ws.send(JSON.stringify(msg));
    } catch {
      // Socket died between deciding to write and writing. The close
      // handler will tidy up.
    }
  }

  private async persist(): Promise<void> {
    await this.ctx.storage.put(STORAGE_KEY, this.core.room);
  }

  private async scheduleAlarm(): Promise<void> {
    const delay = this.core.alarmDelay();
    const existing = await this.ctx.storage.getAlarm();
    if (delay === null) {
      if (existing !== null) await this.ctx.storage.deleteAlarm();
      return;
    }
    const target = Date.now() + delay;
    if (existing === null || existing > target) {
      await this.ctx.storage.setAlarm(target);
    }
  }
}
