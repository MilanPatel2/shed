import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatMsg, ClientMsg, LobbySeat, ServerMsg } from '../../protocol.ts';
import type { PlayerView, RuleConfig } from '../../shed.ts';

export type Status = 'connecting' | 'live' | 'dropped' | 'rejected';

export interface RoomSnapshot {
  status: Status;
  code: string;
  seatId: string | null;
  host: boolean;
  seats: LobbySeat[];
  rules: RuleConfig | null;
  canStart: boolean;
  view: PlayerView | null;
  /** Seconds left on the current turn, counted down locally. */
  secondsLeft: number | null;
  error: string | null;
  /** Live only — never persisted, capped so a long session can't grow forever. */
  chatMessages: ChatMsg[];
}

/** Ping this often; if no pong comes back in time, assume the socket is dead. */
const PING_EVERY = 8_000;
const PONG_DEADLINE = 4_000;
const BACKOFF = [500, 1000, 2000, 4000, 8000, 15_000];

function tokenKey(code: string) {
  return `shed:token:${code}`;
}

/**
 * Owns one socket to one room.
 *
 * Mobile browsers are hostile to long-lived sockets: iOS Safari freezes and
 * often silently kills them when you switch apps, frequently without ever
 * firing a close event. So this doesn't just listen for close — it holds a
 * heartbeat, and reconnects on tab focus and on the network coming back.
 */
export function useRoom(code: string | null, name: string) {
  const [snap, setSnap] = useState<RoomSnapshot>({
    status: 'connecting',
    code: code ?? '',
    seatId: null,
    host: false,
    seats: [],
    rules: null,
    canStart: false,
    view: null,
    secondsLeft: null,
    error: null,
    chatMessages: [],
  });

  const ws = useRef<WebSocket | null>(null);
  const attempt = useRef(0);
  const retryTimer = useRef<number | null>(null);
  const pingTimer = useRef<number | null>(null);
  const pongTimer = useRef<number | null>(null);
  const closedByUs = useRef(false);
  const deadline = useRef<number | null>(null);
  const nameRef = useRef(name);
  nameRef.current = name;

  const clearTimers = useCallback(() => {
    for (const t of [retryTimer, pingTimer, pongTimer]) {
      if (t.current !== null) {
        clearTimeout(t.current);
        t.current = null;
      }
    }
  }, []);

  const send = useCallback((msg: ClientMsg) => {
    const socket = ws.current;
    if (socket?.readyState === WebSocket.OPEN) {
      try {
        socket.send(JSON.stringify(msg));
        return;
      } catch {
        // fall through to the dead-socket path
      }
    }
    // The socket is gone but close may never have fired (locked iPhones do
    // this constantly). Kill it so the reconnect starts now, while the
    // player is looking at the screen, rather than on the next heartbeat.
    try {
      socket?.close();
    } catch {
      /* already dead */
    }
  }, []);

  const connect = useCallback(() => {
    if (!code) return;
    if (ws.current && ws.current.readyState <= WebSocket.OPEN) return;

    clearTimers();
    setSnap((s) => (s.status === 'live' ? s : { ...s, status: 'connecting' }));

    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const socket = new WebSocket(`${proto}://${location.host}/api/rooms/${code}/ws`);
    ws.current = socket;
    closedByUs.current = false;

    const heartbeat = () => {
      pingTimer.current = window.setTimeout(() => {
        if (socket.readyState !== WebSocket.OPEN) return;
        socket.send(JSON.stringify({ t: 'ping' } satisfies ClientMsg));
        // A socket that takes a ping and never answers is a zombie. Kill it
        // ourselves rather than waiting for a close that may never arrive.
        pongTimer.current = window.setTimeout(() => {
          try {
            socket.close();
          } catch {
            /* already gone */
          }
        }, PONG_DEADLINE);
      }, PING_EVERY);
    };

    socket.onopen = () => {
      attempt.current = 0;
      const saved = localStorage.getItem(tokenKey(code)) ?? undefined;
      socket.send(
        JSON.stringify({ t: 'join', name: nameRef.current, token: saved } satisfies ClientMsg),
      );
      heartbeat();
    };

    socket.onmessage = (ev) => {
      let msg: ServerMsg;
      try {
        msg = JSON.parse(ev.data as string) as ServerMsg;
      } catch {
        return;
      }

      if (pongTimer.current !== null) {
        clearTimeout(pongTimer.current);
        pongTimer.current = null;
      }
      if (pingTimer.current !== null) clearTimeout(pingTimer.current);
      heartbeat();

      setSnap((s) => {
        switch (msg.t) {
          case 'welcome':
            localStorage.setItem(tokenKey(msg.code), msg.token);
            return {
              ...s,
              status: 'live',
              code: msg.code,
              seatId: msg.seatId,
              host: msg.host,
              error: null,
            };
          case 'lobby':
            deadline.current = null;
            return {
              ...s,
              status: 'live',
              code: msg.code,
              seats: msg.seats,
              rules: msg.rules,
              canStart: msg.canStart,
              view: null,
              error: null,
            };
          case 'state':
            deadline.current = msg.msLeft === null ? null : Date.now() + msg.msLeft;
            return {
              ...s,
              status: 'live',
              seats: msg.seats,
              view: msg.view,
              // Carries through once play starts, so the rules modal doesn't
              // need to know which message type last populated it.
              rules: msg.view.rules,
              secondsLeft: msg.msLeft === null ? null : Math.ceil(msg.msLeft / 1000),
              error: null,
            };
          case 'chat':
            // Capped so an all-nighter doesn't grow this without bound.
            return { ...s, chatMessages: [...s.chatMessages, msg.message].slice(-200) };
          case 'error':
            // A room that has already started and doesn't know us is
            // terminal — stop retrying and say so.
            if (msg.message.includes('already started')) {
              closedByUs.current = true;
              return { ...s, status: 'rejected', error: msg.message };
            }
            return { ...s, error: msg.message };
          case 'pong':
            return s;
          default:
            return s;
        }
      });
    };

    const dropped = () => {
      if (ws.current === socket) ws.current = null;
      clearTimers();
      if (closedByUs.current) return;

      setSnap((s) => (s.status === 'rejected' ? s : { ...s, status: 'dropped' }));
      const wait = BACKOFF[Math.min(attempt.current++, BACKOFF.length - 1)];
      // Jitter so a whole table reconnecting doesn't arrive in lockstep.
      retryTimer.current = window.setTimeout(connect, wait + Math.random() * 400);
    };

    socket.onclose = dropped;
    socket.onerror = () => {
      try {
        socket.close();
      } catch {
        /* already gone */
      }
    };
  }, [code, clearTimers]);

  useEffect(() => {
    if (!code) return;
    connect();

    // Coming back to the tab is the single most reliable signal that a
    // mobile socket needs checking. Reconnect immediately rather than
    // waiting out the backoff.
    const wake = () => {
      if (document.visibilityState !== 'visible') return;
      attempt.current = 0;
      if (!ws.current || ws.current.readyState > WebSocket.OPEN) connect();
      else send({ t: 'ping' });
    };

    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    window.addEventListener('pageshow', wake);

    return () => {
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
      window.removeEventListener('pageshow', wake);
      closedByUs.current = true;
      clearTimers();
      ws.current?.close();
      ws.current = null;
    };
  }, [code, connect, send, clearTimers]);

  // The server sends a duration; we count it down locally so the number
  // moves every second instead of only when a message arrives.
  useEffect(() => {
    const id = setInterval(() => {
      setSnap((s) => {
        if (deadline.current === null) {
          return s.secondsLeft === null ? s : { ...s, secondsLeft: null };
        }
        const next = Math.max(0, Math.ceil((deadline.current - Date.now()) / 1000));
        return next === s.secondsLeft ? s : { ...s, secondsLeft: next };
      });
    }, 500);
    return () => clearInterval(id);
  }, []);

  const dismissError = useCallback(() => setSnap((s) => ({ ...s, error: null })), []);

  // The host can change hands mid-session (the host walks off and the seat
  // passes on), and only the welcome message carries it directly. Read it
  // off the live seat list so the new host actually gets the host buttons.
  const mySeat = snap.seats.find((s) => s.id === snap.seatId);
  const host = mySeat ? mySeat.host : snap.host;

  return { ...snap, host, send, dismissError };
}

/** Forget a room's seat token — used when you deliberately leave. */
export function forgetRoom(code: string): void {
  localStorage.removeItem(tokenKey(code));
}
