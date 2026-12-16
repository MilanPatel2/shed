import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Card, CardBack } from './Card.tsx';
import type { ClientMsg, LobbySeat } from '../../protocol.ts';
import type { Card as CardData, GameEvent, PlayerView } from '../../shed.ts';

interface TableProps {
  view: PlayerView;
  seats: LobbySeat[];
  host: boolean;
  secondsLeft?: number | null;
  send: (msg: ClientMsg) => void;
}

/**
 * Seats sit on an arc that runs from the left edge, over the top, to the
 * right — you're always at the bottom, looking across the table. Positions
 * are computed rather than hard-coded so two players and five players both
 * space themselves evenly.
 */
function playerPosition(index: number, total: number) {
  const angle = Math.PI + ((index + 1) / (total + 1)) * Math.PI;
  return {
    left: `${50 + 42 * Math.cos(angle)}%`,
    top: `${52 + 34 * Math.sin(angle)}%`,
  };
}

/** Must match .spread-hand's card width (3rem) and gap (0.25rem) in styles.css. */
const HAND_CARD_PX = 48;
const HAND_GAP_PX = 4;
const MAX_HAND_ROWS = 3;
/** Below this a card's rank gets hard to read, so past it we scroll instead. */
const MIN_FIT_CARD_PX = 30;

/**
 * How many cards per row, and whether they need to shrink to get there.
 *
 * Picking a column count purely from the card count (e.g. "always fit 3
 * rows") sounds reasonable but isn't: it can demand more columns than
 * naturally fit at full card size, leaving every card capped narrower than
 * its grid cell and a dead gap after each one — cards visibly not touching,
 * for no reason. So this measures the real container width first, and only
 * shrinks cards once natural-sized ones genuinely wouldn't fit in three rows.
 */
function handLayout(count: number, containerWidth: number): { cols: number; shrink: boolean } {
  if (count <= 0) return { cols: 1, shrink: false };
  const natural = Math.max(1, Math.floor((containerWidth + HAND_GAP_PX) / (HAND_CARD_PX + HAND_GAP_PX)));
  const cols = Math.min(natural, count);
  if (Math.ceil(count / cols) <= MAX_HAND_ROWS) return { cols, shrink: false };
  return { cols: Math.ceil(count / MAX_HAND_ROWS), shrink: true };
}

/**
 * A ring badge in the corner of the table rather than a bar in the flow.
 * Costs no layout space and can't collide with anything below it — the
 * board always has an empty corner to sit in.
 */
function TurnRing({ seconds }: { seconds: number }) {
  const total = 45;
  const r = 15;
  const c = 2 * Math.PI * r;
  const frac = Math.max(0, Math.min(1, seconds / total));
  const low = seconds <= 10;
  return (
    <div className={`ring ${low ? 'ring-low' : ''}`} role="timer" aria-label={`${seconds} seconds left`}>
      <svg viewBox="0 0 36 36" width="36" height="36">
        <circle className="ring-track" cx="18" cy="18" r={r} />
        <circle
          className="ring-progress"
          cx="18"
          cy="18"
          r={r}
          strokeDasharray={c}
          strokeDashoffset={c * (1 - frac)}
        />
      </svg>
      <span className="ring-text">{seconds}</span>
    </div>
  );
}

function nameOf(seats: LobbySeat[], id: string): string {
  return seats.find((s) => s.id === id)?.name ?? 'Someone';
}

/**
 * The draw pile, drawn as an actual stack that visibly thins out. Running low
 * changes how people play, so it shouldn't be a number in small print.
 */
function DeckStack({ count }: { count: number }) {
  if (count === 0) {
    return (
      <div className="stack">
        <div className="card card-pile card-blank">
          <span className="card-blank-text">Empty</span>
        </div>
      </div>
    );
  }

  // Four cards' worth of thickness at a full deck, down to one when it's
  // nearly gone.
  const layers = Math.min(4, Math.max(1, Math.ceil(count / 8)));

  return (
    <div className="stack">
      {Array.from({ length: layers - 1 }, (_, i) => (
        <div
          key={i}
          aria-hidden="true"
          className="card card-pile card-back stack-layer"
          style={{ transform: `translate(${(layers - 1 - i) * -2.5}px, ${(layers - 1 - i) * -2.5}px)` }}
        />
      ))}
      <div className="card card-pile card-back stack-top" role="img" aria-label={`${count} cards left in the deck`}>
        <span className="stack-count">{count}</span>
      </div>
    </div>
  );
}

function sameSet(a: string[], b: string[]): boolean {
  return a.length === b.length && [...a].sort().join() === [...b].sort().join();
}

export function Table({ view, seats, host, secondsLeft, send }: TableProps) {
  const [picked, setPicked] = useState<string[]>([]);
  const [swapFrom, setSwapFrom] = useState<string | null>(null);
  const [burning, setBurning] = useState<CardData | null>(null);
  const lastTop = useRef<CardData | null>(null);
  const [reveal, setReveal] = useState<{ card: CardData; who: string; success: boolean } | null>(
    null,
  );
  // These three fire the instant you tap something, before the server has
  // even seen the message — the point is to never leave a tap looking like
  // it did nothing, whatever the round-trip time turns out to be.
  const [exiting, setExiting] = useState<Set<string>>(new Set());
  const [collecting, setCollecting] = useState(false);
  const [anticipating, setAnticipating] = useState<string | null>(null);

  // Tells apart "the pile got burned" from "someone picked it up" — both
  // otherwise just make the pile go quietly empty, which read as the same
  // thing from a glance.
  const [actionToast, setActionToast] = useState<string | null>(null);

  const rivals = view.opponents;
  const mineRef = useRef<HTMLDivElement>(null);
  const [handOverflows, setHandOverflows] = useState(false);
  const [handWidth, setHandWidth] = useState(0);

  // Measured synchronously before paint so the hand never flashes at the
  // wrong size for a frame while this catches up. Also drives the overflow
  // fade cue for a genuinely huge hand, detected for real rather than
  // guessed at.
  useLayoutEffect(() => {
    const el = mineRef.current;
    if (!el) return;
    const check = () => {
      setHandOverflows(el.scrollHeight > el.clientHeight + 2);
      setHandWidth(el.clientWidth);
    };
    check();
    const ro = new ResizeObserver(check);
    ro.observe(el);
    window.addEventListener('resize', check);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', check);
    };
  }, [view.you.hand.length, view.you.faceUp.length, view.you.faceDownCount, view.phase]);

  const natural = useMemo(
    () => handLayout(view.you.hand.length, handWidth),
    [view.you.hand.length, handWidth],
  );

  // If the hand still runs past the bottom of the screen (a new row landing
  // under the buttons), add columns — shrinking every card a little — until
  // it fits, or until cards would get too small to read, at which point the
  // area scrolls instead. Measured before paint, so no flicker. Starts over
  // whenever anything that changes the available space does.
  const fitKey = `${view.you.hand.length}|${handWidth}|${view.you.faceUp.length}|${view.you.faceDownCount}|${view.phase}|${rivals.length}`;
  const [fit, setFit] = useState({ key: fitKey, extra: 0 });
  const extraCols = fit.key === fitKey ? fit.extra : 0;
  const hand = useMemo(() => {
    if (extraCols === 0) return natural;
    return { cols: Math.min(view.you.hand.length, natural.cols + extraCols), shrink: true };
  }, [natural, extraCols, view.you.hand.length]);

  useLayoutEffect(() => {
    const el = mineRef.current;
    if (!el || view.you.hand.length === 0) return;
    if (el.scrollHeight <= el.clientHeight + 2) return;
    const nextCols = hand.cols + 1;
    if (nextCols > view.you.hand.length) return;
    if ((handWidth - HAND_GAP_PX * (nextCols - 1)) / nextCols < MIN_FIT_CARD_PX) return;
    setFit({ key: fitKey, extra: extraCols + 1 });
  });

  // Everything the interface allows is read straight off the server's list of
  // legal moves. There is not one rule of Shed in this file.
  const plays = useMemo(
    () => view.legalMoves.filter((m) => m.type === 'play') as { cardIds: string[] }[],
    [view.legalMoves],
  );
  const playableIds = useMemo(
    () => new Set(plays.flatMap((m) => m.cardIds)),
    [plays],
  );
  const blindIds = useMemo(
    () =>
      new Set(
        view.legalMoves
          .filter((m) => m.type === 'playBlind')
          .map((m) => (m as { cardId: string }).cardId),
      ),
    [view.legalMoves],
  );
  const canPickUp = view.legalMoves.some((m) => m.type === 'pickup');
  const canReady = view.legalMoves.some((m) => m.type === 'ready');
  const pickedIsLegal = plays.some((m) => sameSet(m.cardIds, picked));

  // Clear the selection whenever the table moves on underneath us.
  useEffect(() => {
    setPicked([]);
    setSwapFrom(null);
  }, [view.pileCount, view.currentPlayer, view.phase]);

  // Remember the last card that was actually sitting on the pile, so a burn
  // has something to sweep away after the pile has already gone.
  useEffect(() => {
    if (view.pileTop) lastTop.current = view.pileTop;
  }, [view.pileTop]);

  // The same view is re-sent whenever anyone at the table connects or drops,
  // so react to a move's events once, keyed on the move counter — not every
  // time a fresh copy of the same events arrives. Starts at the current
  // move so rejoining mid-game doesn't replay whatever happened last.
  const handledTurn = useRef(view.turn);
  const revealTimer = useRef<number | null>(null);
  const burnTimer = useRef<number | null>(null);
  const toastTimer = useRef<number | null>(null);

  useEffect(() => {
    if (view.turn === handledTurn.current) return;
    handledTurn.current = view.turn;
    const events = view.events;

    // A blind card is only known once the server reveals it — flip it in
    // place over the pile before it either lands there or slips into a
    // hand, instead of it just silently appearing.
    const flip = events.find(
      (e): e is Extract<GameEvent, { type: 'blindFlip' }> => e.type === 'blindFlip',
    );
    if (flip) {
      const who = flip.player === view.you.id ? 'You' : nameOf(seats, flip.player);
      if (flip.player === view.you.id) setAnticipating(null);
      setReveal({ card: flip.card, who, success: flip.success });
      if (revealTimer.current !== null) clearTimeout(revealTimer.current);
      revealTimer.current = window.setTimeout(() => setReveal(null), 1000);
    }

    // A burn is the one moment worth animating: the pile leaves the mat.
    if (events.some((e) => e.type === 'burned') && lastTop.current) {
      setBurning(lastTop.current);
      if (burnTimer.current !== null) clearTimeout(burnTimer.current);
      burnTimer.current = window.setTimeout(() => setBurning(null), 520);
    }

    // Both a burn and a pickup end with the pile quietly empty — from a
    // glance those look identical. Say which one actually happened. Skipped
    // when there's also a blind flip this turn, since its own label already
    // covers "played it" vs "missed — picked up the pile".
    const event = flip
      ? undefined
      : events.find(
          (e): e is Extract<GameEvent, { type: 'burned' | 'pickedUp' }> =>
            e.type === 'burned' || e.type === 'pickedUp',
        );
    if (event) {
      const who = event.player === view.you.id ? 'You' : nameOf(seats, event.player);
      setActionToast(
        event.type === 'burned' ? `${who} burned the pile` : `${who} picked up ${event.count}`,
      );
      if (toastTimer.current !== null) clearTimeout(toastTimer.current);
      toastTimer.current = window.setTimeout(() => setActionToast(null), 1400);
    }
    // The hide timers are deliberately not cleared when the next move
    // arrives — doing that left the reveal, burn or toast stuck on screen
    // for good whenever someone moved within a second of the last move.
  }, [view.turn, view.events, view.you.id, seats]);

  useEffect(
    () => () => {
      for (const t of [revealTimer, burnTimer, toastTimer]) {
        if (t.current !== null) clearTimeout(t.current);
      }
    },
    [],
  );

  const tapCard = (id: string) => {
    if (view.phase === 'swap') {
      // Already locked in — the server would only refuse the swap.
      if (!canReady) return;
      setSwapFrom((current) => (current === id ? null : id));
      return;
    }
    setPicked((current) => {
      if (current.includes(id)) return current.filter((x) => x !== id);
      // Adding only makes sense if the bigger selection is itself a legal
      // play — which is what matching ranks amounts to. Anything else means
      // you've changed your mind, so start again from the card you tapped.
      const extended = [...current, id];
      return plays.some((m) => sameSet(m.cardIds, extended)) ? extended : [id];
    });
  };

  const tapFaceUp = (id: string) => {
    if (view.phase === 'swap') {
      if (!swapFrom) return;
      send({ t: 'move', move: { type: 'swap', handCardId: swapFrom, faceUpCardId: id } });
      setSwapFrom(null);
      return;
    }
    tapCard(id);
  };

  const yourTurn = view.isYourTurn;

  // A short buzz when it becomes your go, for the phone lying face up on
  // the table while you're mid-conversation. (Android only — iOS Safari
  // doesn't do vibration, and the pulsing "Your go" covers it there.)
  const wasYourTurn = useRef(yourTurn);
  useEffect(() => {
    if (yourTurn && !wasYourTurn.current) navigator.vibrate?.([40, 60, 40]);
    wasYourTurn.current = yourTurn;
  }, [yourTurn]);

  // Without this, the final card lands and the results screen replaces it
  // in the same instant — the very play that ends the game is never
  // actually seen. Give the landing/burn/reveal animation a beat first.
  const [showResult, setShowResult] = useState(false);
  useEffect(() => {
    if (view.phase !== 'finished') {
      setShowResult(false);
      return;
    }
    const timer = setTimeout(() => setShowResult(true), 1600);
    return () => clearTimeout(timer);
  }, [view.phase]);

  if (view.phase === 'finished' && showResult) {
    return <Result view={view} seats={seats} host={host} send={send} />;
  }

  return (
    <div className={`table ${yourTurn ? 'table-yourturn' : ''}`}>
      <div
        className={`board board-${rivals.length} ${
          // Shrink the felt as soon as the hand wraps onto a second row, so
          // the new row has room rather than landing under the buttons.
          view.you.hand.length > natural.cols ? 'board-squeezed' : ''
        }`}
      >
        {rivals.map((rival, i) => (
          <div
            key={rival.id}
            className={`player ${view.currentPlayer === rival.id ? 'player-turn' : ''} ${
              rival.finished ? 'player-out' : ''
            }`}
            style={playerPosition(i, rivals.length)}
          >
            <span className="player-name">{rival.name}</span>
            <span className={`player-cards ${rivals.length >= 4 ? 'player-cards-tight' : ''}`}>
              {rival.faceUp.map((card) => (
                <Card key={card.id} card={card} size="small" />
              ))}
              {rival.faceUp.length === 0 && !rival.finished && (
                <span className="player-none">no face up</span>
              )}
            </span>
            <span className="player-meta">
              {rival.finished
                ? 'out'
                : `${rival.handCount} in hand · ${rival.faceDownCount} down`}
            </span>
          </div>
        ))}

        <div className="board-centre">
          <div className="felt-slot">
            <DeckStack count={view.deckCount} />
            <p className="felt-label">Deck</p>
          </div>

          <div className="felt-slot">
            <div className={`pile ${collecting ? 'pile-collecting' : ''}`}>
              {burning ? (
                <Card card={burning} size="pile" burning />
              ) : view.pileTop ? (
                // Keyed on the card's own id: React mounts a fresh element
                // whenever the top card changes, and the entrance animation
                // runs automatically because it's a brand new node — no
                // manual trigger needed.
                <Card key={view.pileTop.id} card={view.pileTop} size="pile" landing />
              ) : (
                <div className="card card-pile card-blank">
                  <span className="card-blank-text">Clear</span>
                </div>
              )}
              {view.pileCount > 1 && <span className="pile-depth">{view.pileCount}</span>}
            </div>
            <p className="felt-label">Pile</p>
          </div>
        </div>

        {typeof secondsLeft === 'number' && view.phase !== 'finished' && (
          <TurnRing seconds={secondsLeft} />
        )}

        {reveal && (
          <div className="reveal">
            <div className={`reveal-flip ${reveal.success ? '' : 'reveal-flip-miss'}`}>
              <div className="reveal-face reveal-back" aria-hidden="true" />
              <div className="reveal-face reveal-front">
                <Card card={reveal.card} size="pile" />
              </div>
            </div>
            <p className="reveal-label">
              {reveal.who} {reveal.success ? 'played it' : 'missed — picked up the pile'}
            </p>
          </div>
        )}

        {!reveal && actionToast && <p className="action-toast">{actionToast}</p>}
      </div>

      <p
        key={`${view.currentPlayer}-${view.phase}`}
        className={`callout callout-pop ${yourTurn ? 'callout-you' : 'callout-wait'}`}
      >
        {view.phase === 'swap'
          ? 'Swap your cards'
          : yourTurn
            ? 'Your go'
            : `${nameOf(seats, view.currentPlayer)} to play`}
        {view.phase === 'swap' && (
          <span className="callout-note">
            {swapFrom
              ? 'Now tap a face-up card to trade it.'
              : 'Tap a card in your hand, then one below to swap.'}
          </span>
        )}
        {view.phase !== 'swap' &&
          yourTurn &&
          !canPickUp &&
          playableIds.size === 0 &&
          blindIds.size > 0 && <span className="callout-note">Turn one over and hope.</span>}
      </p>

      <div className={`mine ${handOverflows ? 'mine-scrollable' : ''}`} ref={mineRef}>
        <p className="zone-label">
          Face down · {view.you.faceDownCount}
          {blindIds.size > 0 ? ' · turn one over' : ''}
        </p>
        <div className="spread spread-down">
          {view.you.faceDownCount === 0 && <span className="zone-empty">None left</span>}
          {Array.from({ length: view.you.faceDownCount }, (_, i) => {
            const id = [...blindIds][i];
            // These are out of reach until the very end of a round, so they
            // stay small and out of the way until the moment they matter.
            return id ? (
              <CardBack
                key={i}
                playable
                anticipating={anticipating === id}
                onClick={() => {
                  setAnticipating(id);
                  send({ t: 'move', move: { type: 'playBlind', cardId: id } });
                }}
              />
            ) : (
              <CardBack key={i} size="small" />
            );
          })}
        </div>

        <p className="zone-label">Face up · {view.you.faceUp.length}</p>
        <div className="spread">
          {view.you.faceUp.length === 0 && <span className="zone-empty">None left</span>}
          {view.you.faceUp.map((card) => (
            <Card
              key={card.id}
              card={card}
              playable={view.phase === 'swap' ? Boolean(swapFrom) : playableIds.has(card.id)}
              picked={picked.includes(card.id)}
              exiting={exiting.has(card.id)}
              onClick={() => tapFaceUp(card.id)}
            />
          ))}
        </div>

        <p className="zone-label">Your hand · {view.you.hand.length}</p>
        <div
          className="spread spread-hand"
          data-fit={hand.shrink ? 'fluid' : 'fixed'}
          style={{ '--cols': hand.cols } as CSSProperties}
        >
          {view.you.hand.length === 0 && <span className="zone-empty">Empty</span>}
          {view.you.hand.map((card) => (
            <Card
              key={card.id}
              card={card}
              playable={view.phase === 'swap' ? canReady : playableIds.has(card.id)}
              picked={picked.includes(card.id) || swapFrom === card.id}
              exiting={exiting.has(card.id)}
              onClick={() => tapCard(card.id)}
            />
          ))}
        </div>

        <div className="actions">
          {view.phase === 'swap' ? (
            <button
              type="button"
              className="btn btn-red"
              disabled={!canReady}
              onClick={() => send({ t: 'move', move: { type: 'ready' } })}
            >
              {canReady ? 'Happy with these' : 'Waiting'}
            </button>
          ) : (
            <>
              <button
                type="button"
                className="btn btn-red"
                disabled={!pickedIsLegal || exiting.size > 0}
                onClick={() => {
                  const ids = picked;
                  setExiting(new Set(ids));
                  send({ t: 'move', move: { type: 'play', cardIds: ids } });
                  setPicked([]);
                  // Clears itself even without a server reply — belt and
                  // braces against a dropped connection mid-animation.
                  window.setTimeout(() => setExiting(new Set()), 260);
                }}
              >
                {picked.length > 1 ? `Play ${picked.length}` : 'Play'}
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={!canPickUp || collecting}
                onClick={() => {
                  setCollecting(true);
                  send({ t: 'move', move: { type: 'pickup' } });
                  window.setTimeout(() => setCollecting(false), 420);
                }}
              >
                {view.pileCount > 0 ? `Pick up ${view.pileCount}` : 'Pick up'}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function Result({ view, seats, host, send }: TableProps) {
  const loser = view.loser;
  const youLost = loser === view.you.id;

  return (
    <div className={`result ${youLost ? 'result-lost' : ''}`}>
      {!youLost && <Confetti />}
      <p className="topbar-label">That's the round</p>

      {view.pileTop && (
        <div className="result-final">
          <Card card={view.pileTop} size="pile" />
          <p className="result-final-label">Last card played</p>
        </div>
      )}

      <h1 className="result-verdict">
        {youLost ? "You're left holding the cards" : `${nameOf(seats, loser ?? '')} is left holding the cards`}
      </h1>
      <ol className="result-order">
        {view.finishedOrder.map((id, i) => (
          <li key={id}>
            {i + 1}. {id === view.you.id ? 'You' : nameOf(seats, id)}
          </li>
        ))}
      </ol>
      {host ? (
        <button type="button" className="btn btn-red" onClick={() => send({ t: 'restart' })}>
          Deal again
        </button>
      ) : (
        <p className="bigcode-hint">Waiting for the host to deal again.</p>
      )}
    </div>
  );
}

/** Cards raining down for everyone who got out. Pure CSS once rendered. */
function Confetti() {
  const pieces = useMemo(
    () =>
      Array.from({ length: 36 }, (_, i) => ({
        left: `${(i * 37) % 100}%`,
        delay: `${(i % 12) * 0.12}s`,
        duration: `${2.2 + ((i * 7) % 10) / 10}s`,
      })),
    [],
  );
  return (
    <div className="confetti" aria-hidden="true">
      {pieces.map((p, i) => (
        <i key={i} style={{ left: p.left, animationDelay: p.delay, animationDuration: p.duration }} />
      ))}
    </div>
  );
}
