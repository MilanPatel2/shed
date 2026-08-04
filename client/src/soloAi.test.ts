import { pickMediumMove } from './soloAi.ts';
import { DEFAULT_RULES, createGame, applyMove, type GameState } from '../../shed.ts';

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void): void {
  try {
    fn();
    passed++;
    console.log(`  ok  ${name}`);
  } catch (err) {
    failed++;
    console.log(`FAIL  ${name}\n      ${(err as Error).message}`);
  }
}
function assert(cond: unknown, msg: string): void {
  if (!cond) throw new Error(msg);
}
function eq(a: unknown, b: unknown, msg: string): void {
  if (a !== b) throw new Error(`${msg} — got ${JSON.stringify(a)}, expected ${JSON.stringify(b)}`);
}

function rig(opts: {
  aiHand?: { id: string; rank: number; suit: 'C' | 'D' | 'H' | 'S' }[];
  aiFaceUp?: { id: string; rank: number; suit: 'C' | 'D' | 'H' | 'S' }[];
  aiFaceDownCount?: number;
  humanHand?: { id: string; rank: number; suit: 'C' | 'D' | 'H' | 'S' }[];
  pile?: { id: string; rank: number; suit: 'C' | 'D' | 'H' | 'S' }[];
  rules?: Partial<typeof DEFAULT_RULES>;
}): GameState {
  const rules = { ...DEFAULT_RULES, swapPhase: false, ...opts.rules };
  const state = createGame([{ id: 'ai', name: 'Computer' }, { id: 'you', name: 'You' }], rules, 1);
  state.phase = 'playing';
  state.currentPlayer = 0;
  state.players[0].hand = opts.aiHand ?? [];
  state.players[0].faceUp = opts.aiFaceUp ?? [];
  state.players[0].faceDown = Array.from({ length: opts.aiFaceDownCount ?? 0 }, (_, i) => ({
    id: `AID${i}`,
    rank: 2,
    suit: 'S' as const,
  }));
  state.players[1].hand = opts.humanHand ?? [];
  state.pile = opts.pile ?? [];
  state.deck = [];
  return state;
}

console.log('\nwinning moves');

test('takes a move that wins outright over any other consideration', () => {
  // A 9 would normally lose to a lower-rank preference, but it's the last card.
  const g = rig({ aiHand: [{ id: 'S9', rank: 9, suit: 'S' }], pile: [{ id: 'H4', rank: 4, suit: 'H' }] });
  const move = pickMediumMove(g, 'ai');
  assert(move?.type === 'play', 'plays it');
  eq(JSON.stringify((move as { cardIds: string[] }).cardIds), JSON.stringify(['S9']), 'the winning card');
});

test('wins from face-up once the hand is empty', () => {
  const g = rig({
    aiFaceUp: [{ id: 'CK', rank: 13, suit: 'C' }],
    pile: [{ id: 'H4', rank: 4, suit: 'H' }],
  });
  const move = pickMediumMove(g, 'ai');
  eq(JSON.stringify((move as { cardIds: string[] }).cardIds), JSON.stringify(['CK']), 'plays the last face-up card to win');
});

console.log('\nrank preference');

test('prefers the lower of two legal non-wild ranks', () => {
  const g = rig({
    aiHand: [
      { id: 'S6', rank: 6, suit: 'S' },
      { id: 'H9', rank: 9, suit: 'H' },
    ],
    pile: [{ id: 'D4', rank: 4, suit: 'D' }],
  });
  const move = pickMediumMove(g, 'ai');
  eq(JSON.stringify((move as { cardIds: string[] }).cardIds), JSON.stringify(['S6']), 'the 6, not the 9');
});

test('hoards a 2 or 10 rather than spending it when a normal card also works', () => {
  const g = rig({
    aiHand: [
      { id: 'S10', rank: 10, suit: 'S' },
      { id: 'H8', rank: 8, suit: 'H' },
    ],
    pile: [{ id: 'D4', rank: 4, suit: 'D' }],
  });
  const move = pickMediumMove(g, 'ai');
  eq(JSON.stringify((move as { cardIds: string[] }).cardIds), JSON.stringify(['H8']), 'plays the 8, keeps the 10 in hand');
});

test('plays the wild when it is the only legal option', () => {
  const g = rig({
    aiHand: [{ id: 'S2', rank: 2, suit: 'S' }],
    pile: [{ id: 'DK', rank: 13, suit: 'D' }],
  });
  const move = pickMediumMove(g, 'ai');
  assert(move?.type === 'play', 'has to play it');
  eq(JSON.stringify((move as { cardIds: string[] }).cardIds), JSON.stringify(['S2']), 'the only card it has');
});

console.log('\nmultiples');

test('plays every copy of a rank rather than holding one back', () => {
  const g = rig({
    aiHand: [
      { id: 'S6', rank: 6, suit: 'S' },
      { id: 'D6', rank: 6, suit: 'D' },
      { id: 'H9', rank: 9, suit: 'H' },
    ],
    pile: [{ id: 'C4', rank: 4, suit: 'C' }],
  });
  const move = pickMediumMove(g, 'ai');
  const ids = (move as { cardIds: string[] }).cardIds;
  eq(ids.length, 2, 'both 6s at once');
  assert(ids.includes('S6') && ids.includes('D6'), 'the matching pair');
});

console.log('\nno legal play');

test('picks up when there is no legal play, exactly as the server would require', () => {
  const g = rig({ aiHand: [{ id: 'H4', rank: 4, suit: 'H' }], pile: [{ id: 'SA', rank: 14, suit: 'S' }] });
  const move = pickMediumMove(g, 'ai');
  eq(move?.type, 'pickup', 'no other option');
});

test('takes a forced blind flip once hand and face-up are both empty', () => {
  const g = rig({ aiFaceDownCount: 3, pile: [{ id: 'H4', rank: 4, suit: 'H' }] });
  const move = pickMediumMove(g, 'ai');
  eq(move?.type, 'playBlind', 'nothing else to play');
});

console.log('\nfairness — never touches the hidden human hand');

test('the decision is identical no matter what the human is holding', () => {
  const base = () =>
    rig({
      aiHand: [
        { id: 'S6', rank: 6, suit: 'S' },
        { id: 'H9', rank: 9, suit: 'H' },
      ],
      pile: [{ id: 'D4', rank: 4, suit: 'D' }],
    });

  const a = base();
  a.players[1].hand = [{ id: 'CA', rank: 14, suit: 'C' }];
  const moveA = pickMediumMove(a, 'ai');

  const b = base();
  b.players[1].hand = [
    { id: 'C2', rank: 2, suit: 'C' },
    { id: 'C3', rank: 3, suit: 'C' },
    { id: 'C4', rank: 4, suit: 'C' },
  ];
  const moveB = pickMediumMove(b, 'ai');

  eq(JSON.stringify(moveA), JSON.stringify(moveB), 'human hand contents never change the AI move');
});

test('the decision is identical no matter what its own face-down cards are', () => {
  // Face-down contents are random per rig() but shouldn't matter while hand/faceUp are non-empty.
  const g1 = rig({
    aiHand: [{ id: 'S6', rank: 6, suit: 'S' }],
    pile: [{ id: 'D4', rank: 4, suit: 'D' }],
    aiFaceDownCount: 3,
  });
  const g2 = rig({
    aiHand: [{ id: 'S6', rank: 6, suit: 'S' }],
    pile: [{ id: 'D4', rank: 4, suit: 'D' }],
    aiFaceDownCount: 0,
  });
  eq(
    JSON.stringify(pickMediumMove(g1, 'ai')),
    JSON.stringify(pickMediumMove(g2, 'ai')),
    'face-down count irrelevant while hand still has cards',
  );
});

console.log('\nfull games always finish');

test('a full solo-style game between two medium AIs always reaches an ending', () => {
  for (let seed = 1; seed <= 100; seed++) {
    let g = createGame(
      [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
      { ...DEFAULT_RULES, swapPhase: false },
      seed,
    );
    let guard = 0;
    while (g.phase !== 'finished' && guard++ < 20000) {
      const id = g.players[g.currentPlayer].id;
      const move = pickMediumMove(g, id);
      assert(move !== null, `seed ${seed}: AI had no move`);
      g = applyMove(g, id, move!);
    }
    assert(g.phase === 'finished', `seed ${seed}: never finished`);
    assert(g.loser !== null, `seed ${seed}: no loser recorded`);
  }
});

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
