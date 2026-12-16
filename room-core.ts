/**
 * Room logic, with zero Cloudflare in it.
 *
 * Takes messages in, returns messages out. The Durable Object wrapper does
 * the sockets and storage; everything that could actually be wrong lives
 * here, where a test can reach it.
 */

import {
  DEFAULT_RULES,
  applyMove,
  createGame,
  legalMoves,
  viewFor,
  IllegalMove,
  type GameState,
  type Move,
  type RuleConfig,
} from './shed.ts';
import type { ChatMsg, ClientMsg, LobbySeat, ServerMsg } from './protocol.ts';

export const MAX_SEATS = 5;
export const MIN_SEATS = 2;
/**
 * How long anyone gets on their turn. Applies whether or not they're
 * connected — a phone in a pocket and a phone in a hand hold the table up
 * exactly the same amount.
 */
export const TURN_LIMIT_MS = 45_000;
/** Crude flood protection, per socket. */
export const RATE_LIMIT = { windowMs: 10_000, max: 60 };

export interface Seat {
  id: string;
  name: string;
  /** Secret. Lives in the client's localStorage, never leaves that client. */
  token: string;
  connId: string | null;
  host: boolean;
  /** When they dropped, for the autoplay grace period. */
  disconnectedAt: number | null;
}

export interface RoomState {
  code: string;
  seats: Seat[];
  rules: RuleConfig;
  game: GameState | null;
  phase: 'lobby' | 'playing';
  /** When the current turn runs out. Null in the lobby or once finished. */
  turnEndsAt: number | null;
}

export interface Outbound {
  conn: string;
  msg: ServerMsg;
}

export interface CoreDeps {
  now: () => number;
  random: () => number;
  /** Opaque, unguessable. crypto.randomUUID() in production. */
  newId: () => string;
}

export function emptyRoom(code: string): RoomState {
  return {
    code,
    seats: [],
    rules: { ...DEFAULT_RULES },
    game: null,
    phase: 'lobby',
    turnEndsAt: null,
  };
}

export class RoomCore {
  private hits = new Map<string, number[]>();

  room: RoomState;
  private deps: CoreDeps;

  constructor(room: RoomState, deps: CoreDeps) {
    this.room = room;
    this.deps = deps;
  }

  // -------------------------------------------------------------------------
  // Entry points
  // -------------------------------------------------------------------------

  handle(connId: string, raw: unknown): Outbound[] {
    if (this.rateLimited(connId)) {
      return [{ conn: connId, msg: { t: 'error', message: 'Slow down' } }];
    }

    const msg = raw as ClientMsg;
    if (!msg || typeof msg !== 'object' || typeof msg.t !== 'string') {
      return [{ conn: connId, msg: { t: 'error', message: 'Malformed message' } }];
    }

    try {
      switch (msg.t) {
        case 'ping': return [{ conn: connId, msg: { t: 'pong' } }];
        case 'join': return this.join(connId, msg.name, msg.token);
        case 'rename': return this.rename(connId, msg.name);
        case 'rules': return this.setRules(connId, msg.patch);
        case 'start': return this.start(connId);
        case 'move': return this.move(connId, msg.move);
        case 'restart': return this.restart(connId);
        case 'chat': return this.chat(connId, msg.text);
        default:
          return [{ conn: connId, msg: { t: 'error', message: 'Unknown message' } }];
      }
    } catch (err) {
      const message = err instanceof IllegalMove ? err.message : 'Something went wrong';
      return [{ conn: connId, msg: { t: 'error', message } }];
    }
  }

  disconnect(connId: string): Outbound[] {
    const seat = this.room.seats.find((s) => s.connId === connId);
    if (!seat) return [];
    seat.connId = null;
    seat.disconnectedAt = this.deps.now();
    this.hits.delete(connId);

    // In the lobby nobody has invested anything yet, so free the seat.
    // Mid-game the seat is held — they're coming back from the bar.
    if (this.room.phase === 'lobby') {
      this.room.seats = this.room.seats.filter((s) => s.id !== seat.id);
    }
    this.ensureHost();
    return this.broadcast();
  }

  /**
   * Called on a timer. If the clock has run out on the current turn, play a
   * deliberately unambitious move for them so the table keeps moving.
   */
  tick(): { out: Outbound[]; nextAlarmMs: number | null } {
    const { game, phase, turnEndsAt } = this.room;
    if (phase !== 'playing' || !game || game.phase === 'finished') {
      return { out: [], nextAlarmMs: null };
    }
    if (turnEndsAt === null) return { out: [], nextAlarmMs: null };

    const left = turnEndsAt - this.deps.now();
    if (left > 0) return { out: [], nextAlarmMs: left };

    // Out of time in the swap phase: lock in everyone who hasn't, as they
    // are. Otherwise one phone left in a pocket holds the whole table at the
    // swap screen forever, since nobody has a turn for the clock to chase.
    if (game.phase === 'swap') {
      let next = game;
      for (const p of game.players) {
        if (!p.ready) next = applyMove(next, p.id, { type: 'ready' });
      }
      this.room.game = next;
      this.startTurnClock();
      return { out: this.broadcast(), nextAlarmMs: this.alarmDelay() };
    }

    const current = game.players[game.currentPlayer].id;
    const auto = pickAutoMove(game, current);
    if (!auto) return { out: [], nextAlarmMs: null };

    this.room.game = applyMove(game, current, auto);
    this.startTurnClock();
    return { out: this.broadcast(), nextAlarmMs: this.alarmDelay() };
  }

  /** Milliseconds left on the current turn, for the countdown on each phone. */
  msLeft(): number | null {
    if (this.room.phase !== 'playing' || this.room.turnEndsAt === null) return null;
    const gamePhase = this.room.game?.phase;
    if (gamePhase !== 'playing' && gamePhase !== 'swap') return null;
    return Math.max(0, this.room.turnEndsAt - this.deps.now());
  }

  /** How long until the current turn runs out. */
  alarmDelay(): number | null {
    const left = this.msLeft();
    if (left === null) return null;
    return Math.max(250, left);
  }

  /**
   * The clock runs during the swap phase (one shared clock for everyone to
   * lock in) and during play (one per turn). A finished game has nobody to
   * chase.
   */
  private startTurnClock(): void {
    const { game } = this.room;
    this.room.turnEndsAt =
      this.room.phase === 'playing' && game && (game.phase === 'playing' || game.phase === 'swap')
        ? this.deps.now() + TURN_LIMIT_MS
        : null;
  }

  // -------------------------------------------------------------------------
  // Handlers
  // -------------------------------------------------------------------------

  private join(connId: string, rawName: string, token?: string): Outbound[] {
    const name = cleanName(rawName);

    // Reclaiming a seat: the token is the only thing that proves it's you.
    if (token) {
      const seat = this.room.seats.find((s) => s.token === token);
      if (seat) {
        if (seat.connId && seat.connId !== connId) {
          // Two tabs, one seat. Newest wins; the old socket gets dropped.
          seat.connId = null;
        }
        seat.connId = connId;
        seat.disconnectedAt = null;
        if (name) seat.name = name;
        this.ensureHost();
        return [this.welcome(connId, seat), ...this.broadcast()];
      }
    }

    if (this.room.phase !== 'lobby') {
      return [{ conn: connId, msg: { t: 'error', message: 'That game has already started' } }];
    }
    if (this.room.seats.length >= MAX_SEATS) {
      return [{ conn: connId, msg: { t: 'error', message: 'Room is full' } }];
    }
    if (this.room.seats.some((s) => s.connId === connId)) {
      return [{ conn: connId, msg: { t: 'error', message: 'Already joined' } }];
    }

    const seat: Seat = {
      id: this.deps.newId(),
      name: name || `Player ${this.room.seats.length + 1}`,
      token: this.deps.newId(),
      connId,
      host: this.room.seats.length === 0,
      disconnectedAt: null,
    };
    this.room.seats.push(seat);
    this.ensureHost();
    return [this.welcome(connId, seat), ...this.broadcast()];
  }

  private rename(connId: string, rawName: string): Outbound[] {
    const seat = this.requireSeat(connId);
    const name = cleanName(rawName);
    if (!name) return [{ conn: connId, msg: { t: 'error', message: 'Pick a name' } }];
    seat.name = name;
    return this.broadcast();
  }

  private setRules(connId: string, patch: Partial<RuleConfig>): Outbound[] {
    const seat = this.requireSeat(connId);
    if (!seat.host) {
      return [{ conn: connId, msg: { t: 'error', message: 'Only the host sets house rules' } }];
    }
    if (this.room.phase !== 'lobby') {
      return [{ conn: connId, msg: { t: 'error', message: 'Rules are locked once you start' } }];
    }
    this.room.rules = sanitiseRules({ ...this.room.rules, ...patch });
    return this.broadcast();
  }

  private start(connId: string): Outbound[] {
    const seat = this.requireSeat(connId);
    if (!seat.host) {
      return [{ conn: connId, msg: { t: 'error', message: 'Only the host can start' } }];
    }
    if (this.room.phase !== 'lobby') {
      return [{ conn: connId, msg: { t: 'error', message: 'Already playing' } }];
    }
    if (this.room.seats.length < MIN_SEATS) {
      return [{ conn: connId, msg: { t: 'error', message: 'Need at least two of you' } }];
    }

    this.room.game = createGame(
      this.room.seats.map((s) => ({ id: s.id, name: s.name })),
      this.room.rules,
      Math.floor(this.deps.random() * 0x7fffffff),
    );
    this.room.phase = 'playing';
    this.startTurnClock();
    return this.broadcast();
  }

  private move(connId: string, move: Move): Outbound[] {
    const seat = this.requireSeat(connId);
    if (this.room.phase !== 'playing' || !this.room.game) {
      return [{ conn: connId, msg: { t: 'error', message: 'No game running' } }];
    }
    // The seat is derived from the socket, never from the message. A client
    // cannot move for anyone but itself.
    const wasSwap = this.room.game.phase === 'swap';
    this.room.game = applyMove(this.room.game, seat.id, move);
    // The swap clock is shared: one person swapping doesn't buy everyone
    // else more time. Every other move starts a fresh turn.
    if (!(wasSwap && this.room.game.phase === 'swap')) this.startTurnClock();
    return this.broadcast();
  }

  private restart(connId: string): Outbound[] {
    const seat = this.requireSeat(connId);
    if (!seat.host) {
      return [{ conn: connId, msg: { t: 'error', message: 'Only the host can restart' } }];
    }
    this.room.game = null;
    this.room.phase = 'lobby';
    this.room.turnEndsAt = null;
    // Anyone who wandered off during the last game loses their seat now.
    this.room.seats = this.room.seats.filter((s) => s.connId !== null);
    this.ensureHost();
    return this.broadcast();
  }

  /**
   * Chat is deliberately not part of `this.room` — it never reaches
   * `ctx.storage`, so it's gone the moment nobody's connected to hear it.
   * Just a fan-out to whoever's here right now.
   */
  private chat(connId: string, rawText: string): Outbound[] {
    const seat = this.requireSeat(connId);
    const text = cleanChatText(rawText);
    if (!text) return [];

    const message: ChatMsg = {
      id: this.deps.newId(),
      seatId: seat.id,
      name: seat.name,
      text,
      ts: this.deps.now(),
    };
    return this.room.seats
      .filter((s) => s.connId !== null)
      .map((s) => ({ conn: s.connId!, msg: { t: 'chat', message } as ServerMsg }));
  }

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  private requireSeat(connId: string): Seat {
    const seat = this.room.seats.find((s) => s.connId === connId);
    if (!seat) throw new IllegalMove('Join the room first');
    return seat;
  }

  private welcome(connId: string, seat: Seat): Outbound {
    return {
      conn: connId,
      msg: {
        t: 'welcome',
        seatId: seat.id,
        token: seat.token,
        code: this.room.code,
        host: seat.host,
      },
    };
  }

  private lobbySeats(): LobbySeat[] {
    return this.room.seats.map((s) => ({
      id: s.id,
      name: s.name,
      connected: s.connId !== null,
      host: s.host,
    }));
  }

  /** Every connected socket gets a message built only from what it may see. */
  broadcast(): Outbound[] {
    const seats = this.lobbySeats();
    const out: Outbound[] = [];
    for (const seat of this.room.seats) {
      if (!seat.connId) continue;
      if (this.room.phase === 'playing' && this.room.game) {
        out.push({
          conn: seat.connId,
          msg: {
            t: 'state',
            view: viewFor(this.room.game, seat.id),
            seats,
            // Relative, not a timestamp: phone clocks disagree with ours.
            msLeft: this.msLeft(),
          },
        });
      } else {
        out.push({
          conn: seat.connId,
          msg: {
            t: 'lobby',
            code: this.room.code,
            seats,
            rules: this.room.rules,
            canStart: this.room.seats.length >= MIN_SEATS,
          },
        });
      }
    }
    return out;
  }

  private ensureHost(): void {
    if (this.room.seats.length === 0) return;
    if (this.room.seats.some((s) => s.host && s.connId !== null)) return;
    // Host walked off — hand it to the first person still connected.
    const heir = this.room.seats.find((s) => s.connId !== null) ?? this.room.seats[0];
    for (const s of this.room.seats) s.host = s === heir;
  }

  private rateLimited(connId: string): boolean {
    const now = this.deps.now();
    const hits = (this.hits.get(connId) ?? []).filter(
      (t) => now - t < RATE_LIMIT.windowMs,
    );
    hits.push(now);
    this.hits.set(connId, hits);
    return hits.length > RATE_LIMIT.max;
  }
}

// ---------------------------------------------------------------------------
// Autoplay
// ---------------------------------------------------------------------------

/**
 * Deliberately dim: dump the lowest card that works and hoard the specials,
 * so a disconnected player isn't actively sabotaged by the server.
 */
export function pickAutoMove(state: GameState, playerId: string): Move | null {
  const moves = legalMoves(state, playerId);
  if (moves.length === 0) return null;

  const player = state.players.find((p) => p.id === playerId)!;
  const plays = moves.filter((m) => m.type === 'play');
  if (plays.length > 0) {
    const pool = [...player.hand, ...player.faceUp];
    const rankOf = (m: Extract<Move, { type: 'play' }>) =>
      pool.find((c) => c.id === m.cardIds[0])?.rank ?? 99;
    // Keep 2s and 10s back, and play as few cards as we can get away with.
    const score = (m: Extract<Move, { type: 'play' }>) => {
      const rank = rankOf(m);
      const special = rank === 2 || rank === 10 ? 100 : 0;
      return special + rank + m.cardIds.length * 0.1;
    };
    return plays.sort((a, b) => score(a as never) - score(b as never))[0];
  }

  const pickup = moves.find((m) => m.type === 'pickup');
  if (pickup) return pickup;
  return moves[0];
}

// ---------------------------------------------------------------------------
// Input hygiene
// ---------------------------------------------------------------------------

export function cleanName(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/\s+/g, ' ').trim().slice(0, 16);
}

/** Strip control characters, collapse whitespace, cap length. Empty is valid — the caller drops it. */
export function cleanChatText(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  // eslint-disable-next-line no-control-regex
  return raw.replace(/[\u0000-\u001F\u007F]/g, '').replace(/\s+/g, ' ').trim().slice(0, 240);
}

/** Never trust a rules patch off the wire — clamp it into something sane. */
export function sanitiseRules(rules: RuleConfig): RuleConfig {
  const bool = (v: unknown, fallback: boolean) =>
    typeof v === 'boolean' ? v : fallback;
  const size = (v: unknown, fallback: number) =>
    typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 5 ? v : fallback;

  const start = ['lowestCard', 'random', 'firstSeat'].includes(
    rules.startingPlayer as string,
  )
    ? rules.startingPlayer
    : DEFAULT_RULES.startingPlayer;

  return {
    twoResets: bool(rules.twoResets, DEFAULT_RULES.twoResets),
    tenBurns: bool(rules.tenBurns, DEFAULT_RULES.tenBurns),
    threeIsInvisible: bool(rules.threeIsInvisible, DEFAULT_RULES.threeIsInvisible),
    sevenForcesLower: bool(rules.sevenForcesLower, DEFAULT_RULES.sevenForcesLower),
    eightSkips: bool(rules.eightSkips, DEFAULT_RULES.eightSkips),
    fourOfAKindBurns: bool(rules.fourOfAKindBurns, DEFAULT_RULES.fourOfAKindBurns),
    handSize: size(rules.handSize, DEFAULT_RULES.handSize),
    faceUpSize: size(rules.faceUpSize, DEFAULT_RULES.faceUpSize),
    faceDownSize: size(rules.faceDownSize, DEFAULT_RULES.faceDownSize),
    swapPhase: bool(rules.swapPhase, DEFAULT_RULES.swapPhase),
    startingPlayer: start,
    burnGrantsExtraTurn: bool(
      rules.burnGrantsExtraTurn,
      DEFAULT_RULES.burnGrantsExtraTurn,
    ),
  };
}
