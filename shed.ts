/**
 * Shed — pure game engine.
 *
 * No networking, no rendering, no I/O. Every function is deterministic given
 * a seed, so the server can replay a game from its move log.
 *
 * The bits you'll most likely want to edit are DEFAULT_RULES and the two
 * functions marked "RULE HOOK".
 */

// ---------------------------------------------------------------------------
// Cards
// ---------------------------------------------------------------------------

export const SUITS = ['C', 'D', 'H', 'S'] as const;
export type Suit = (typeof SUITS)[number];

/** 2..10 are face value, J=11, Q=12, K=13, A=14. */
export type Rank = number;

export interface Card {
  /** Stable unique id, e.g. "H7". Use this in moves, never array indices. */
  id: string;
  rank: Rank;
  suit: Suit;
}

export const RANK_LABEL: Record<number, string> = {
  2: '2', 3: '3', 4: '4', 5: '5', 6: '6', 7: '7', 8: '8', 9: '9',
  10: '10', 11: 'J', 12: 'Q', 13: 'K', 14: 'A',
};

export function cardLabel(c: Card): string {
  return `${RANK_LABEL[c.rank]}${c.suit}`;
}

export function buildDeck(): Card[] {
  const deck: Card[] = [];
  for (const suit of SUITS) {
    for (let rank = 2; rank <= 14; rank++) {
      deck.push({ id: `${suit}${RANK_LABEL[rank]}`, rank, suit });
    }
  }
  return deck;
}

// ---------------------------------------------------------------------------
// Rules
// ---------------------------------------------------------------------------

export interface RuleConfig {
  /** 2 can be played on anything and resets the pile to the bottom. */
  twoResets: boolean;
  /** 10 can be played on anything and burns the pile. */
  tenBurns: boolean;
  /** 3 is transparent: it takes the value of the card underneath it. */
  threeIsInvisible: boolean;
  /** After a 7, the next player must play 7 or lower. */
  sevenForcesLower: boolean;
  /** An 8 skips the next player. Two 8s skip two players, and so on. */
  eightSkips: boolean;
  /** Four of the same rank on top of the pile burns it. */
  fourOfAKindBurns: boolean;
  /** Cards dealt to each zone. Classic is 3/3/3. */
  handSize: number;
  faceUpSize: number;
  faceDownSize: number;
  /** Let players swap hand and face-up cards before the first turn. */
  swapPhase: boolean;
  /** Who goes first. */
  startingPlayer: 'lowestCard' | 'random' | 'firstSeat';
  /**
   * Whether a burn gives the same player another turn.
   * Almost everyone plays this as true.
   */
  burnGrantsExtraTurn: boolean;
}

export const DEFAULT_RULES: RuleConfig = {
  twoResets: true,
  tenBurns: true,
  threeIsInvisible: true,
  sevenForcesLower: true,
  eightSkips: false,
  fourOfAKindBurns: true,
  handSize: 3,
  faceUpSize: 3,
  faceDownSize: 3,
  swapPhase: true,
  startingPlayer: 'lowestCard',
  burnGrantsExtraTurn: true,
};

/** Ranks that ignore the normal "equal or higher" comparison. */
function isWildRank(rank: Rank, rules: RuleConfig): boolean {
  if (rules.twoResets && rank === 2) return true;
  if (rules.tenBurns && rank === 10) return true;
  if (rules.threeIsInvisible && rank === 3) return true;
  return false;
}

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

export type Zone = 'hand' | 'faceUp' | 'faceDown';

export interface Player {
  id: string;
  name: string;
  hand: Card[];
  faceUp: Card[];
  faceDown: Card[];
  /** Set once the player has no cards left anywhere. */
  finished: boolean;
  /** Swap phase only. */
  ready: boolean;
}

export type Phase = 'swap' | 'playing' | 'finished';

export interface GameState {
  rules: RuleConfig;
  phase: Phase;
  players: Player[];
  deck: Card[];
  /** Discard pile. Last element is the top card. */
  pile: Card[];
  /** Burned cards, out of the game for good. */
  burned: Card[];
  turn: number;
  /** Index into players. */
  currentPlayer: number;
  /** Order in which players went out. Everyone but the last one. */
  finishedOrder: string[];
  /** Whoever's left holding cards when everyone else is out. */
  loser: string | null;
  rng: number;
  events: GameEvent[];
}

export type GameEvent =
  | { type: 'dealt' }
  | { type: 'swapped'; player: string }
  | { type: 'started'; player: string }
  | { type: 'played'; player: string; cards: Card[]; from: Zone }
  | { type: 'blindFlip'; player: string; card: Card; success: boolean }
  | { type: 'burned'; player: string; count: number }
  | { type: 'pickedUp'; player: string; count: number }
  | { type: 'drew'; player: string; count: number }
  | { type: 'skipped'; player: string }
  | { type: 'finished'; player: string; place: number }
  | { type: 'gameOver'; loser: string };

// ---------------------------------------------------------------------------
// Moves
// ---------------------------------------------------------------------------

export type Move =
  | { type: 'swap'; handCardId: string; faceUpCardId: string }
  | { type: 'ready' }
  | { type: 'play'; cardIds: string[] }
  | { type: 'pickup' }
  | { type: 'playBlind'; cardId: string };

export class IllegalMove extends Error {}

// ---------------------------------------------------------------------------
// RNG — mulberry32. Seeded so games are reproducible.
// ---------------------------------------------------------------------------

function nextRandom(state: GameState): number {
  state.rng = (state.rng + 0x6d2b79f5) | 0;
  let t = state.rng;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}

function shuffle(cards: Card[], state: GameState): Card[] {
  const out = cards.slice();
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(nextRandom(state) * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

// ---------------------------------------------------------------------------
// Setup
// ---------------------------------------------------------------------------

export function createGame(
  players: { id: string; name: string }[],
  rules: RuleConfig = DEFAULT_RULES,
  seed = 1,
): GameState {
  if (players.length < 2) throw new IllegalMove('Need at least 2 players');

  const perPlayer = rules.handSize + rules.faceUpSize + rules.faceDownSize;
  if (players.length * perPlayer > 52) {
    throw new IllegalMove('Too many players for one deck — add a second deck');
  }

  const state: GameState = {
    rules,
    phase: rules.swapPhase ? 'swap' : 'playing',
    players: players.map((p) => ({
      id: p.id,
      name: p.name,
      hand: [],
      faceUp: [],
      faceDown: [],
      finished: false,
      ready: !rules.swapPhase,
    })),
    deck: [],
    pile: [],
    burned: [],
    turn: 0,
    currentPlayer: 0,
    finishedOrder: [],
    loser: null,
    rng: seed | 0,
    events: [],
  };

  const deck = shuffle(buildDeck(), state);

  for (const player of state.players) {
    player.faceDown = deck.splice(0, rules.faceDownSize);
    player.faceUp = deck.splice(0, rules.faceUpSize);
    player.hand = deck.splice(0, rules.handSize);
    sortHand(player);
  }
  state.deck = deck;
  state.events.push({ type: 'dealt' });

  if (!rules.swapPhase) beginPlay(state);
  return state;
}

function sortHand(player: Player): void {
  player.hand.sort((a, b) => a.rank - b.rank || a.suit.localeCompare(b.suit));
}

function beginPlay(state: GameState): void {
  state.phase = 'playing';
  state.currentPlayer = pickStartingPlayer(state);
  state.events.push({
    type: 'started',
    player: state.players[state.currentPlayer].id,
  });
}

function pickStartingPlayer(state: GameState): number {
  const { startingPlayer } = state.rules;
  if (startingPlayer === 'firstSeat') return 0;
  if (startingPlayer === 'random') {
    return Math.floor(nextRandom(state) * state.players.length);
  }
  // lowestCard: whoever holds the lowest normal card opens. Wild cards
  // (2/3/10) don't count, since opening with them would be a waste.
  let best = 0;
  let bestRank = Infinity;
  state.players.forEach((player, i) => {
    for (const card of player.hand) {
      if (isWildRank(card.rank, state.rules)) continue;
      if (card.rank < bestRank) {
        bestRank = card.rank;
        best = i;
      }
    }
  });
  return best;
}

// ---------------------------------------------------------------------------
// Pile inspection
// ---------------------------------------------------------------------------

/**
 * RULE HOOK — the rank a play has to beat.
 * Returns null when the pile is empty (or is nothing but transparent 3s),
 * meaning anything goes.
 */
export function effectiveTopRank(state: GameState): Rank | null {
  const { pile, rules } = state;
  for (let i = pile.length - 1; i >= 0; i--) {
    if (rules.threeIsInvisible && pile[i].rank === 3) continue;
    return pile[i].rank;
  }
  return null;
}

/** RULE HOOK — can a card of this rank legally go on the pile right now? */
export function canPlayRank(state: GameState, rank: Rank): boolean {
  const { rules } = state;
  if (isWildRank(rank, rules)) return true;

  const top = effectiveTopRank(state);
  if (top === null) return true;

  if (rules.sevenForcesLower && top === 7) return rank <= 7;
  return rank >= top;
}

/** Which zone the player must play from this turn. */
export function activeZone(player: Player): Zone | null {
  if (player.hand.length > 0) return 'hand';
  if (player.faceUp.length > 0) return 'faceUp';
  if (player.faceDown.length > 0) return 'faceDown';
  return null;
}

function countTopSameRank(state: GameState): number {
  const { pile } = state;
  if (pile.length === 0) return 0;
  const rank = pile[pile.length - 1].rank;
  let count = 0;
  for (let i = pile.length - 1; i >= 0 && pile[i].rank === rank; i--) count++;
  return count;
}

/**
 * Every non-empty subset, smallest first. A single deck caps a group at four
 * cards (15 subsets), so this stays small; the guard is there in case anyone
 * ever deals from two decks.
 */
function combinations<T>(items: T[]): T[][] {
  const n = Math.min(items.length, 10);
  const masks: number[] = [];
  for (let mask = 1; mask < 1 << n; mask++) masks.push(mask);
  masks.sort((a, b) => bitCount(a) - bitCount(b) || a - b);
  return masks.map((mask) => items.filter((_, i) => mask & (1 << i)));
}

function bitCount(n: number): number {
  let count = 0;
  while (n) {
    n &= n - 1;
    count++;
  }
  return count;
}

// ---------------------------------------------------------------------------
// Legal moves
// ---------------------------------------------------------------------------

export function legalMoves(state: GameState, playerId: string): Move[] {
  if (state.phase === 'finished') return [];
  const player = getPlayer(state, playerId);

  if (state.phase === 'swap') {
    if (player.ready) return [];
    const moves: Move[] = [{ type: 'ready' }];
    for (const h of player.hand) {
      for (const f of player.faceUp) {
        moves.push({ type: 'swap', handCardId: h.id, faceUpCardId: f.id });
      }
    }
    return moves;
  }

  if (state.players[state.currentPlayer].id !== playerId) return [];

  const zone = activeZone(player);
  if (zone === null) return [];

  if (zone === 'faceDown') {
    // Blind cards are a gamble — every one of them is a "move".
    return player.faceDown.map((c) => ({ type: 'playBlind', cardId: c.id }));
  }

  const cards = zone === 'hand' ? player.hand : player.faceUp;
  const byRank = new Map<Rank, Card[]>();
  for (const card of cards) {
    if (!byRank.has(card.rank)) byRank.set(card.rank, []);
    byRank.get(card.rank)!.push(card);
  }

  const moves: Move[] = [];
  for (const [rank, group] of byRank) {
    if (!canPlayRank(state, rank)) continue;
    // Every combination, not just the first n. Cards of the same rank are
    // interchangeable in play, but they are distinct things to tap in a UI,
    // so a player picking the second of two 9s must get a legal move back.
    for (const combo of combinations(group)) {
      moves.push({ type: 'play', cardIds: combo.map((c) => c.id) });
    }
  }

  if (moves.length === 0 && state.pile.length > 0) {
    moves.push({ type: 'pickup' });
  }
  return moves;
}

export function hasLegalPlay(state: GameState, playerId: string): boolean {
  return legalMoves(state, playerId).some((m) => m.type === 'play');
}

// ---------------------------------------------------------------------------
// Applying moves
// ---------------------------------------------------------------------------

export function applyMove(
  state: GameState,
  playerId: string,
  move: Move,
): GameState {
  const next = clone(state);
  next.events = [];
  const player = getPlayer(next, playerId);

  switch (move.type) {
    case 'swap':
      applySwap(next, player, move);
      break;
    case 'ready':
      applyReady(next, player);
      break;
    case 'play':
      requireTurn(next, player);
      applyPlay(next, player, move.cardIds);
      break;
    case 'pickup':
      requireTurn(next, player);
      applyPickup(next, player);
      break;
    case 'playBlind':
      requireTurn(next, player);
      applyBlind(next, player, move.cardId);
      break;
    default:
      throw new IllegalMove('Unknown move');
  }

  next.turn++;
  return next;
}

function requireTurn(state: GameState, player: Player): void {
  if (state.phase !== 'playing') throw new IllegalMove('Game is not in play');
  if (state.players[state.currentPlayer].id !== player.id) {
    throw new IllegalMove(`Not ${player.name}'s turn`);
  }
}

function applySwap(state: GameState, player: Player, move: Extract<Move, { type: 'swap' }>): void {
  if (state.phase !== 'swap') throw new IllegalMove('Swapping is closed');
  if (player.ready) throw new IllegalMove('Already locked in');

  const hIndex = player.hand.findIndex((c) => c.id === move.handCardId);
  const fIndex = player.faceUp.findIndex((c) => c.id === move.faceUpCardId);
  if (hIndex < 0) throw new IllegalMove('Card not in hand');
  if (fIndex < 0) throw new IllegalMove('Card not face up');

  const tmp = player.hand[hIndex];
  player.hand[hIndex] = player.faceUp[fIndex];
  player.faceUp[fIndex] = tmp;
  sortHand(player);
  state.events.push({ type: 'swapped', player: player.id });
}

function applyReady(state: GameState, player: Player): void {
  if (state.phase !== 'swap') throw new IllegalMove('Swapping is closed');
  player.ready = true;
  if (state.players.every((p) => p.ready)) beginPlay(state);
}

function applyPlay(state: GameState, player: Player, cardIds: string[]): void {
  if (cardIds.length === 0) throw new IllegalMove('No cards selected');

  const zone = activeZone(player);
  if (zone === null) throw new IllegalMove('Nothing left to play');
  if (zone === 'faceDown') throw new IllegalMove('Use playBlind for face-down cards');

  const source = zone === 'hand' ? player.hand : player.faceUp;
  const cards = cardIds.map((id) => {
    const card = source.find((c) => c.id === id);
    if (!card) throw new IllegalMove(`Card ${id} is not in your ${zone}`);
    return card;
  });

  if (new Set(cardIds).size !== cardIds.length) {
    throw new IllegalMove('Duplicate card in play');
  }
  const rank = cards[0].rank;
  if (cards.some((c) => c.rank !== rank)) {
    throw new IllegalMove('Multi-card plays must all be the same rank');
  }
  if (!canPlayRank(state, rank)) {
    throw new IllegalMove(`Cannot play ${RANK_LABEL[rank]} on that pile`);
  }

  for (const card of cards) {
    source.splice(source.indexOf(card), 1);
    state.pile.push(card);
  }
  state.events.push({ type: 'played', player: player.id, cards, from: zone });

  resolveAfterPlay(state, player, rank, cards.length);
}

function applyBlind(state: GameState, player: Player, cardId: string): void {
  if (activeZone(player) !== 'faceDown') {
    throw new IllegalMove('You still have cards in hand or face up');
  }
  const index = player.faceDown.findIndex((c) => c.id === cardId);
  if (index < 0) throw new IllegalMove('Not one of your face-down cards');

  const [card] = player.faceDown.splice(index, 1);
  const ok = canPlayRank(state, card.rank);
  state.events.push({ type: 'blindFlip', player: player.id, card, success: ok });

  if (!ok) {
    // Bad luck: you eat the pile and the card you just turned over.
    const picked = state.pile.length + 1;
    player.hand.push(...state.pile, card);
    state.pile = [];
    sortHand(player);
    state.events.push({ type: 'pickedUp', player: player.id, count: picked });
    advanceTurn(state, 0);
    return;
  }

  state.pile.push(card);
  resolveAfterPlay(state, player, card.rank, 1);
}

/** Burns, refills, skips, going out — everything that happens after cards land. */
function resolveAfterPlay(
  state: GameState,
  player: Player,
  rank: Rank,
  count: number,
): void {
  const { rules } = state;

  const burnByTen = rules.tenBurns && rank === 10;
  const burnByFour = rules.fourOfAKindBurns && countTopSameRank(state) >= 4;
  const burned = burnByTen || burnByFour;

  if (burned) {
    state.burned.push(...state.pile);
    state.events.push({ type: 'burned', player: player.id, count: state.pile.length });
    state.pile = [];
  }

  refill(state, player);

  if (checkFinished(state, player)) {
    // A player who goes out never gets the extra turn from a burn.
    advanceTurn(state, 0);
    return;
  }

  if (burned && rules.burnGrantsExtraTurn) return; // same player goes again

  const skips = rules.eightSkips && rank === 8 ? count : 0;
  advanceTurn(state, skips);
}

function applyPickup(state: GameState, player: Player): void {
  if (state.pile.length === 0) throw new IllegalMove('Nothing to pick up');
  if (hasLegalPlay(state, player.id)) {
    throw new IllegalMove('You have a legal play — you must take it');
  }
  const count = state.pile.length;
  player.hand.push(...state.pile);
  state.pile = [];
  sortHand(player);
  state.events.push({ type: 'pickedUp', player: player.id, count });
  advanceTurn(state, 0);
}

function refill(state: GameState, player: Player): void {
  let drawn = 0;
  while (state.deck.length > 0 && player.hand.length < state.rules.handSize) {
    player.hand.push(state.deck.pop()!);
    drawn++;
  }
  if (drawn > 0) {
    sortHand(player);
    state.events.push({ type: 'drew', player: player.id, count: drawn });
  }
}

function checkFinished(state: GameState, player: Player): boolean {
  if (player.finished) return true;
  if (activeZone(player) !== null) return false;

  player.finished = true;
  state.finishedOrder.push(player.id);
  state.events.push({
    type: 'finished',
    player: player.id,
    place: state.finishedOrder.length,
  });

  const remaining = state.players.filter((p) => !p.finished);
  if (remaining.length <= 1) {
    state.phase = 'finished';
    state.loser = remaining[0]?.id ?? null;
    if (state.loser) {
      state.events.push({ type: 'gameOver', loser: state.loser });
    }
  }
  return true;
}

function advanceTurn(state: GameState, skips: number): void {
  if (state.phase !== 'playing') return;
  let steps = 1 + skips;
  let index = state.currentPlayer;
  while (steps > 0) {
    index = (index + 1) % state.players.length;
    if (!state.players[index].finished) {
      steps--;
      if (steps > 0) {
        state.events.push({ type: 'skipped', player: state.players[index].id });
      }
    }
  }
  state.currentPlayer = index;
}

// ---------------------------------------------------------------------------
// Views — what a given player is allowed to see
// ---------------------------------------------------------------------------

export interface PlayerView {
  /** The house rules in effect for this game. Same for every player. */
  rules: RuleConfig;
  you: {
    id: string;
    hand: Card[];
    faceUp: Card[];
    /** You don't know your own blind cards either. */
    faceDownCount: number;
    finished: boolean;
    ready: boolean;
  };
  opponents: {
    id: string;
    name: string;
    handCount: number;
    faceUp: Card[];
    faceDownCount: number;
    finished: boolean;
    ready: boolean;
  }[];
  phase: Phase;
  deckCount: number;
  pileCount: number;
  /** Only the top card is visible — the rest of the pile is face down-ish. */
  pileTop: Card | null;
  effectiveTop: Rank | null;
  burnedCount: number;
  currentPlayer: string;
  isYourTurn: boolean;
  legalMoves: Move[];
  finishedOrder: string[];
  loser: string | null;
  /**
   * Bumps once per move. The same view is re-sent whenever anyone connects
   * or drops, so clients use this to tell a new move's events from a repeat.
   */
  turn: number;
  events: GameEvent[];
}

/**
 * Send this to the client, never the raw GameState. The engine is the only
 * thing that ever sees face-down cards or the deck order.
 */
export function viewFor(state: GameState, playerId: string): PlayerView {
  const me = getPlayer(state, playerId);
  return {
    rules: state.rules,
    you: {
      id: me.id,
      hand: me.hand,
      faceUp: me.faceUp,
      faceDownCount: me.faceDown.length,
      finished: me.finished,
      ready: me.ready,
    },
    opponents: state.players
      .filter((p) => p.id !== playerId)
      .map((p) => ({
        id: p.id,
        name: p.name,
        handCount: p.hand.length,
        faceUp: p.faceUp,
        faceDownCount: p.faceDown.length,
        finished: p.finished,
        ready: p.ready,
      })),
    phase: state.phase,
    deckCount: state.deck.length,
    pileCount: state.pile.length,
    pileTop: state.pile.length ? state.pile[state.pile.length - 1] : null,
    effectiveTop: effectiveTopRank(state),
    burnedCount: state.burned.length,
    currentPlayer: state.players[state.currentPlayer].id,
    isYourTurn:
      state.phase === 'playing' &&
      state.players[state.currentPlayer].id === playerId,
    legalMoves: legalMoves(state, playerId),
    finishedOrder: state.finishedOrder,
    loser: state.loser,
    turn: state.turn,
    events: state.events,
  };
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function getPlayer(state: GameState, playerId: string): Player {
  const player = state.players.find((p) => p.id === playerId);
  if (!player) throw new IllegalMove(`No such player: ${playerId}`);
  return player;
}

function clone(state: GameState): GameState {
  return structuredClone(state);
}
