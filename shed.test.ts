import {
  DEFAULT_RULES,
  createGame,
  applyMove,
  legalMoves,
  canPlayRank,
  effectiveTopRank,
  viewFor,
  buildDeck,
  IllegalMove,
  type GameState,
  type RuleConfig,
  type Card,
} from './shed.ts';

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
  if (a !== b) throw new Error(`${msg} — got ${String(a)}, expected ${String(b)}`);
}

/** Build a fully controlled state so tests aren't at the mercy of the shuffle. */
function rig(opts: {
  hands: Card[][];
  faceUp?: Card[][];
  faceDown?: Card[][];
  pile?: Card[];
  deck?: Card[];
  rules?: Partial<RuleConfig>;
}): GameState {
  const rules = { ...DEFAULT_RULES, swapPhase: false, ...opts.rules };
  const seats = Math.max(2, opts.hands.length);
  const state = createGame(
    Array.from({ length: seats }, (_, i) => ({ id: `p${i}`, name: `P${i}` })),
    rules,
    42,
  );
  state.phase = 'playing';
  state.currentPlayer = 0;
  state.players.forEach((p, i) => {
    p.hand = opts.hands[i] ?? [];
    p.faceUp = opts.faceUp?.[i] ?? [];
    p.faceDown = opts.faceDown?.[i] ?? [];
    p.finished = false;
  });
  state.pile = opts.pile ?? [];
  state.deck = opts.deck ?? [];
  state.burned = [];
  return state;
}

const all = buildDeck();
/** c('H7') -> the 7 of hearts. */
function c(id: string): Card {
  const suit = id[0];
  const label = id.slice(1);
  const rank = { J: 11, Q: 12, K: 13, A: 14 }[label] ?? Number(label);
  const card = all.find((x) => x.suit === suit && x.rank === rank);
  if (!card) throw new Error(`no card ${id}`);
  return { ...card };
}

// ---------------------------------------------------------------------------

console.log('\nsetup');

test('deck is 52 unique cards', () => {
  const deck = buildDeck();
  eq(deck.length, 52, 'deck size');
  eq(new Set(deck.map((x) => x.id)).size, 52, 'unique ids');
});

test('deal gives everyone 3/3/3 and leaves the rest', () => {
  const g = createGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
  for (const p of g.players) {
    eq(p.hand.length, 3, 'hand');
    eq(p.faceUp.length, 3, 'faceUp');
    eq(p.faceDown.length, 3, 'faceDown');
  }
  eq(g.deck.length, 52 - 18, 'deck remainder');
});

test('same seed deals the same game, different seed does not', () => {
  const a = createGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], DEFAULT_RULES, 7);
  const b = createGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], DEFAULT_RULES, 7);
  const d = createGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], DEFAULT_RULES, 8);
  eq(JSON.stringify(a.players), JSON.stringify(b.players), 'same seed');
  assert(JSON.stringify(a.players) !== JSON.stringify(d.players), 'different seed');
});

test('too many players for one deck is rejected', () => {
  const many = Array.from({ length: 6 }, (_, i) => ({ id: `p${i}`, name: `P${i}` }));
  let threw = false;
  try {
    createGame(many);
  } catch (e) {
    threw = e instanceof IllegalMove;
  }
  assert(threw, 'should reject 6 players on one deck');
});

console.log('\nlegality');

test('anything goes on an empty pile', () => {
  const g = rig({ hands: [[c('C4')], []] });
  assert(canPlayRank(g, 4), '4 on empty');
  assert(canPlayRank(g, 14), 'A on empty');
});

test('equal or higher', () => {
  const g = rig({ hands: [[]], pile: [c('C9')] });
  assert(!canPlayRank(g, 8), '8 on 9');
  assert(canPlayRank(g, 9), '9 on 9');
  assert(canPlayRank(g, 13), 'K on 9');
});

test('2 and 10 go on anything', () => {
  const g = rig({ hands: [[]], pile: [c('CA')] });
  assert(canPlayRank(g, 2), '2 on ace');
  assert(canPlayRank(g, 10), '10 on ace');
});

test('3 is a mirror by default, and can be switched off', () => {
  const on = rig({ hands: [[]], pile: [c('CA')] });
  assert(canPlayRank(on, 3), '3 plays on an ace by default');
  const off = rig({ hands: [[]], pile: [c('CA')], rules: { threeIsInvisible: false } });
  assert(!canPlayRank(off, 3), '3 blocked when the rule is off');
});

test('a 2 resets the pile', () => {
  const g = rig({ hands: [[]], pile: [c('CA'), c('D2')] });
  eq(effectiveTopRank(g), 2, 'top is 2');
  assert(canPlayRank(g, 4), '4 after a 2');
});

test('7 forces the next play lower', () => {
  const g = rig({ hands: [[]], pile: [c('C7')] });
  assert(canPlayRank(g, 5), '5 on 7');
  assert(canPlayRank(g, 7), '7 on 7');
  assert(!canPlayRank(g, 9), '9 on 7');
  assert(canPlayRank(g, 10), '10 still burns through a 7');
});

test('7 rule off means normal comparison', () => {
  const g = rig({ hands: [[]], pile: [c('C7')], rules: { sevenForcesLower: false } });
  assert(canPlayRank(g, 9), '9 on 7');
  assert(!canPlayRank(g, 5), '5 on 7');
});

test('transparent 3 takes the value underneath', () => {
  const g = rig({
    hands: [[]],
    pile: [c('CK'), c('D3')],
    rules: { threeIsInvisible: true },
  });
  eq(effectiveTopRank(g), 13, 'sees through the 3 to the king');
  assert(!canPlayRank(g, 4), '4 on a 3-over-king');
  assert(canPlayRank(g, 14), 'ace on a 3-over-king');
  assert(canPlayRank(g, 3), 'another 3 always plays');
});

test('a pile of nothing but 3s plays as empty', () => {
  const g = rig({ hands: [[]], pile: [c('C3'), c('D3')], rules: { threeIsInvisible: true } });
  eq(effectiveTopRank(g), null, 'no real top card');
  assert(canPlayRank(g, 4), 'anything goes');
});

console.log('\nplaying');

test('playing removes from hand and lands on the pile', () => {
  const g0 = rig({ hands: [[c('C9'), c('DK')], [c('S4')]] });
  const g = applyMove(g0, 'p0', { type: 'play', cardIds: ['C9'] });
  eq(g.players[0].hand.length, 1, 'hand shrank');
  eq(g.pile.length, 1, 'pile grew');
  eq(g.pile[0].id, 'C9', 'right card');
  eq(g.currentPlayer, 1, 'turn passed');
});

test('either of two matching cards can be played on its own', () => {
  const g = rig({
    hands: [[c('C9'), c('D9'), c('HK')], []],
    pile: [c('S4')],
  });
  const ids = legalMoves(g, 'p0')
    .filter((m) => m.type === 'play')
    .map((m) => (m as { cardIds: string[] }).cardIds.join(','));
  assert(ids.includes('C9'), 'first 9 alone');
  assert(ids.includes('D9'), 'second 9 alone');
  assert(ids.includes('C9,D9'), 'both together');
});

test('every combination of a group of four is offered', () => {
  const g = rig({
    hands: [[c('C9'), c('D9'), c('H9'), c('S9')], []],
    pile: [c('S4')],
  });
  const plays = legalMoves(g, 'p0').filter((m) => m.type === 'play');
  // 4 singles + 6 pairs + 4 triples + 1 quad
  eq(plays.length, 15, 'subset count');
  eq(new Set(plays.map((m) => JSON.stringify(m))).size, 15, 'all distinct');
});

test('playing the second of a pair is accepted', () => {
  const g0 = rig({ hands: [[c('C9'), c('D9')], [c('S4')]], pile: [c('S4')] });
  const g = applyMove(g0, 'p0', { type: 'play', cardIds: ['D9'] });
  eq(g.pile[g.pile.length - 1].id, 'D9', 'second 9 landed');
  eq(g.players[0].hand[0].id, 'C9', 'first 9 still in hand');
});

test('multi-card plays must match rank', () => {
  const g = rig({ hands: [[c('C9'), c('D9'), c('HK')], []] });
  applyMove(g, 'p0', { type: 'play', cardIds: ['C9', 'D9'] });
  let threw = false;
  try {
    applyMove(g, 'p0', { type: 'play', cardIds: ['C9', 'HK'] });
  } catch (e) {
    threw = e instanceof IllegalMove;
  }
  assert(threw, 'mixed ranks rejected');
});

test('you cannot play out of turn', () => {
  const g = rig({ hands: [[c('C9')], [c('S4')]] });
  let threw = false;
  try {
    applyMove(g, 'p1', { type: 'play', cardIds: ['S4'] });
  } catch (e) {
    threw = e instanceof IllegalMove;
  }
  assert(threw, 'out of turn rejected');
});

test('you cannot play a card you do not hold', () => {
  const g = rig({ hands: [[c('C9')], [c('S4')]] });
  let threw = false;
  try {
    applyMove(g, 'p0', { type: 'play', cardIds: ['S4'] });
  } catch (e) {
    threw = e instanceof IllegalMove;
  }
  assert(threw, 'phantom card rejected');
});

test('applyMove does not mutate the previous state', () => {
  const g0 = rig({ hands: [[c('C9'), c('DK')], [c('S4')]] });
  const before = JSON.stringify(g0);
  applyMove(g0, 'p0', { type: 'play', cardIds: ['C9'] });
  eq(JSON.stringify(g0), before, 'original untouched');
});

console.log('\nburning');

test('a 10 burns the pile and you go again', () => {
  const g0 = rig({ hands: [[c('C10'), c('DK')], [c('S4')]], pile: [c('H5'), c('S6')] });
  const g = applyMove(g0, 'p0', { type: 'play', cardIds: ['C10'] });
  eq(g.pile.length, 0, 'pile cleared');
  eq(g.burned.length, 3, 'three cards burned');
  eq(g.currentPlayer, 0, 'same player again');
});

test('four of a kind in one go burns', () => {
  const g0 = rig({
    hands: [[c('C9'), c('D9'), c('H9'), c('S9')], [c('S4')]],
    pile: [c('H5')],
  });
  const g = applyMove(g0, 'p0', { type: 'play', cardIds: ['C9', 'D9', 'H9', 'S9'] });
  eq(g.pile.length, 0, 'pile cleared');
  eq(g.currentPlayer, 0, 'same player again');
});

test('four of a kind built up across turns burns', () => {
  const g0 = rig({
    hands: [[c('S9')], [c('S4')]],
    pile: [c('C9'), c('D9'), c('H9')],
  });
  const g = applyMove(g0, 'p0', { type: 'play', cardIds: ['S9'] });
  eq(g.pile.length, 0, 'completing the set burns it');
});

test('burnGrantsExtraTurn off passes the turn on', () => {
  const g0 = rig({
    hands: [[c('C10'), c('DK')], [c('S4')]],
    pile: [c('H5')],
    rules: { burnGrantsExtraTurn: false },
  });
  const g = applyMove(g0, 'p0', { type: 'play', cardIds: ['C10'] });
  eq(g.currentPlayer, 1, 'turn passed');
});

console.log('\npicking up');

test('no legal play means pick up the pile', () => {
  const g0 = rig({ hands: [[c('C4')], [c('S5')]], pile: [c('HK')] });
  const moves = legalMoves(g0, 'p0');
  eq(moves.length, 1, 'only one option');
  eq(moves[0].type, 'pickup', 'and it is pickup');
  const g = applyMove(g0, 'p0', { type: 'pickup' });
  eq(g.players[0].hand.length, 2, 'pile joined the hand');
  eq(g.pile.length, 0, 'pile empty');
  eq(g.currentPlayer, 1, 'turn passed');
});

test('you cannot duck a legal play by picking up', () => {
  const g = rig({ hands: [[c('CA')], [c('S5')]], pile: [c('H4')] });
  let threw = false;
  try {
    applyMove(g, 'p0', { type: 'pickup' });
  } catch (e) {
    threw = e instanceof IllegalMove;
  }
  assert(threw, 'must play the ace');
});

console.log('\ndrawing');

test('you draw back up to three while the deck lasts', () => {
  const g0 = rig({
    hands: [[c('C9'), c('DK'), c('HQ')], [c('S4')]],
    deck: [c('S2'), c('S3')],
  });
  const g = applyMove(g0, 'p0', { type: 'play', cardIds: ['C9'] });
  eq(g.players[0].hand.length, 3, 'back up to three');
  eq(g.deck.length, 1, 'one drawn');
});

test('empty deck means no refill', () => {
  const g0 = rig({ hands: [[c('C9'), c('DK')], [c('S4')]], deck: [] });
  const g = applyMove(g0, 'p0', { type: 'play', cardIds: ['C9'] });
  eq(g.players[0].hand.length, 1, 'no refill');
});

console.log('\nzones');

test('face-up cards only unlock once the hand is empty', () => {
  const g = rig({ hands: [[c('C9')], []], faceUp: [[c('DA')], []] });
  const moves = legalMoves(g, 'p0');
  assert(
    moves.every((m) => m.type !== 'play' || !m.cardIds.includes('DA')),
    'face-up not offered yet',
  );
});

test('with an empty hand you play face-up', () => {
  const g0 = rig({ hands: [[], []], faceUp: [[c('DA'), c('C5')], []], pile: [c('H4')] });
  const g = applyMove(g0, 'p0', { type: 'play', cardIds: ['C5'] });
  eq(g.players[0].faceUp.length, 1, 'face-up card gone');
  eq(g.pile[g.pile.length - 1].id, 'C5', 'on the pile');
});

test('blind cards come last', () => {
  const g = rig({ hands: [[], []], faceUp: [[c('DA')], []], faceDown: [[c('C5')], []] });
  const moves = legalMoves(g, 'p0');
  assert(moves.every((m) => m.type !== 'playBlind'), 'blind locked while face-up remain');
});

console.log('\nblind cards');

test('a lucky blind card plays normally', () => {
  const g0 = rig({ hands: [[], []], faceDown: [[c('CA'), c('D5')], []], pile: [c('H4')] });
  const g = applyMove(g0, 'p0', { type: 'playBlind', cardId: 'CA' });
  eq(g.pile[g.pile.length - 1].id, 'CA', 'ace landed');
  eq(g.players[0].faceDown.length, 1, 'one blind card left');
  eq(g.currentPlayer, 1, 'turn passed');
});

test('an unlucky blind card eats the pile plus itself', () => {
  const g0 = rig({
    hands: [[], []],
    faceDown: [[c('C4'), c('D5')], []],
    pile: [c('HK'), c('SQ')],
  });
  const g = applyMove(g0, 'p0', { type: 'playBlind', cardId: 'C4' });
  eq(g.players[0].hand.length, 3, 'pile plus the flipped card');
  eq(g.pile.length, 0, 'pile cleared');
  eq(g.players[0].faceDown.length, 1, 'blind card is gone either way');
  const flip = g.events.find((e) => e.type === 'blindFlip');
  assert(flip && flip.type === 'blindFlip' && !flip.success, 'flip recorded as a miss');
});

test('a blind 10 still burns', () => {
  const g0 = rig({ hands: [[], []], faceDown: [[c('C10')], []], pile: [c('HK')] });
  const g = applyMove(g0, 'p0', { type: 'playBlind', cardId: 'C10' });
  eq(g.burned.length, 2, 'burned');
  eq(g.pile.length, 0, 'pile cleared');
});

console.log('\nskips');

test('an 8 skips the next player when enabled', () => {
  const g0 = rig({
    hands: [[c('C8'), c('HA')], [c('S4')], [c('D6')]],
    rules: { eightSkips: true, sevenForcesLower: false },
  });
  const g = applyMove(g0, 'p0', { type: 'play', cardIds: ['C8'] });
  eq(g.currentPlayer, 2, 'p1 skipped');
});

test('two 8s skip two players', () => {
  const g0 = rig({
    hands: [[c('C8'), c('D8'), c('HA')], [c('S4')], [c('D6')], [c('H6')]],
    rules: { eightSkips: true, sevenForcesLower: false },
  });
  const g = applyMove(g0, 'p0', { type: 'play', cardIds: ['C8', 'D8'] });
  eq(g.currentPlayer, 3, 'two skipped');
});

console.log('\nending');

test('emptying every zone puts you out', () => {
  const g0 = rig({ hands: [[c('CA')], [c('S4')], [c('D6')]], pile: [c('H4')] });
  const g = applyMove(g0, 'p0', { type: 'play', cardIds: ['CA'] });
  assert(g.players[0].finished, 'p0 is out');
  eq(g.finishedOrder[0], 'p0', 'first place');
  eq(g.phase, 'playing', 'game continues');
  eq(g.currentPlayer, 1, 'turn moved on');
});

test('going out on a burn does not hand you another turn', () => {
  const g0 = rig({ hands: [[c('C10')], [c('S4')], [c('D6')]], pile: [c('H4')] });
  const g = applyMove(g0, 'p0', { type: 'play', cardIds: ['C10'] });
  assert(g.players[0].finished, 'p0 is out');
  eq(g.currentPlayer, 1, 'turn moved on');
});

test('the last player standing is the loser', () => {
  const g0 = rig({ hands: [[c('CA')], [c('S4')]], pile: [c('H4')] });
  const g = applyMove(g0, 'p0', { type: 'play', cardIds: ['CA'] });
  eq(g.phase, 'finished', 'game over');
  eq(g.loser, 'p1', 'p1 lost');
});

test('finished players are skipped in the turn order', () => {
  const g0 = rig({ hands: [[c('CA'), c('H2')], [], [c('D6')]], pile: [c('H4')] });
  g0.players[1].finished = true;
  const g = applyMove(g0, 'p0', { type: 'play', cardIds: ['CA'] });
  eq(g.currentPlayer, 2, 'skipped the finished player');
});

console.log('\nviews');

test('a view carries the active house rules', () => {
  const g = createGame(
    [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }],
    { ...DEFAULT_RULES, eightSkips: true },
  );
  const v = viewFor(g, 'a');
  eq(v.rules.eightSkips, true, 'sees the actual rule config');
  eq(v.rules.handSize, DEFAULT_RULES.handSize, 'and the rest of it');
});

test('a view never leaks hidden cards', () => {
  const g = createGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }]);
  const v = viewFor(g, 'a');
  const json = JSON.stringify(v);
  eq(v.opponents[0].handCount, 3, 'opponent hand is a count');
  assert(!('hand' in (v.opponents[0] as object)), 'no opponent hand array');
  eq(v.you.faceDownCount, 3, 'own blind cards are a count too');
  for (const card of g.players[1].hand) {
    assert(!json.includes(`"${card.id}"`), `leaked opponent card ${card.id}`);
  }
  for (const card of g.players[0].faceDown) {
    assert(!json.includes(`"${card.id}"`), `leaked own blind card ${card.id}`);
  }
  for (const card of g.deck) {
    assert(!json.includes(`"${card.id}"`), `leaked deck card ${card.id}`);
  }
});

test('only the top of the pile is visible', () => {
  const g = rig({ hands: [[c('C9')], []], pile: [c('H4'), c('S6')] });
  const v = viewFor(g, 'p0');
  eq(v.pileTop?.id, 'S6', 'top card');
  eq(v.pileCount, 2, 'count only for the rest');
});

console.log('\nswap phase');

test('swapping trades a hand card for a face-up one, then locks', () => {
  const g0 = createGame([{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }], DEFAULT_RULES, 3);
  const h = g0.players[0].hand[0].id;
  const f = g0.players[0].faceUp[0].id;
  const g1 = applyMove(g0, 'a', { type: 'swap', handCardId: h, faceUpCardId: f });
  assert(g1.players[0].faceUp.some((x) => x.id === h), 'hand card moved up');
  assert(g1.players[0].hand.some((x) => x.id === f), 'face-up card came down');

  const g2 = applyMove(g1, 'a', { type: 'ready' });
  eq(g2.phase, 'swap', 'still waiting on B');
  const g3 = applyMove(g2, 'b', { type: 'ready' });
  eq(g3.phase, 'playing', 'play begins');

  let threw = false;
  try {
    applyMove(g3, 'a', { type: 'swap', handCardId: h, faceUpCardId: f });
  } catch (e) {
    threw = e instanceof IllegalMove;
  }
  assert(threw, 'swapping is closed once play starts');
});

console.log('\nfull game');

test('a random game always reaches an ending with cards conserved', () => {
  for (let seed = 1; seed <= 200; seed++) {
    let g = createGame(
      [
        { id: 'a', name: 'A' },
        { id: 'b', name: 'B' },
        { id: 'c', name: 'C' },
      ],
      { ...DEFAULT_RULES, swapPhase: false, eightSkips: true, threeIsInvisible: true },
      seed,
    );

    // Seeded chooser so any failure reproduces exactly.
    let rngState = seed | 0;
    const rand = () => {
      rngState = (rngState + 0x6d2b79f5) | 0;
      let t = rngState;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    let guard = 0;
    while (g.phase !== 'finished' && guard++ < 20000) {
      const id = g.players[g.currentPlayer].id;
      const moves = legalMoves(g, id);
      assert(moves.length > 0, `seed ${seed}: player ${id} was stuck`);
      const move = moves[Math.floor(rand() * moves.length)];
      g = applyMove(g, id, move);

      const total =
        g.deck.length +
        g.pile.length +
        g.burned.length +
        g.players.reduce(
          (n, p) => n + p.hand.length + p.faceUp.length + p.faceDown.length,
          0,
        );
      eq(total, 52, `seed ${seed}: cards went missing`);
    }
    assert(g.phase === 'finished', `seed ${seed}: game never ended (${guard} moves)`);
    assert(g.loser !== null, `seed ${seed}: no loser`);
    eq(g.finishedOrder.length, 2, `seed ${seed}: two players should finish`);
  }
});

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
