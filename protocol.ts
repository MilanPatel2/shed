/**
 * Wire protocol. Import this from both the worker and the client so the two
 * can't drift apart.
 */

import type { Move, PlayerView, RuleConfig } from './shed.ts';

export interface LobbySeat {
  id: string;
  name: string;
  connected: boolean;
  host: boolean;
}

/** Client -> server. */
export type ClientMsg =
  /** First message on every socket. Send a saved token to reclaim your seat. */
  | { t: 'join'; name: string; token?: string }
  | { t: 'rename'; name: string }
  | { t: 'rules'; patch: Partial<RuleConfig> }
  | { t: 'start' }
  | { t: 'move'; move: Move }
  | { t: 'restart' }
  | { t: 'chat'; text: string }
  | { t: 'ping' };

export interface ChatMsg {
  id: string;
  seatId: string;
  name: string;
  text: string;
  ts: number;
}

/** Server -> client. */
export type ServerMsg =
  /** Save the token. It's how you get your seat back when the phone locks. */
  | { t: 'welcome'; seatId: string; token: string; code: string; host: boolean }
  | { t: 'lobby'; code: string; seats: LobbySeat[]; rules: RuleConfig; canStart: boolean }
  /** msLeft is a duration, not a timestamp — client clocks can't be trusted. */
  | { t: 'state'; view: PlayerView; seats: LobbySeat[]; msLeft: number | null }
  /** Live only — never written to room storage, gone when the room forgets you. */
  | { t: 'chat'; message: ChatMsg }
  | { t: 'error'; message: string }
  | { t: 'pong' };

/**
 * No vowels, and none of the pairs that get misheard or misread across a
 * table: 0/O, 1/I/L, 5/S, 2/Z. Dropping vowels also means a room
 * code can never accidentally spell something you'd rather not read out
 * across a crowded pub.
 */
export const CODE_ALPHABET = 'BCDFGHJKMNPQRTVWXY23479';

export function makeRoomCode(random: () => number, length = 4): string {
  let out = '';
  for (let i = 0; i < length; i++) {
    out += CODE_ALPHABET[Math.floor(random() * CODE_ALPHABET.length)];
  }
  return out;
}

export function isValidCode(code: string): boolean {
  return (
    code.length === 4 &&
    [...code].every((ch) => CODE_ALPHABET.includes(ch))
  );
}
