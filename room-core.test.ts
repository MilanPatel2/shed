import {
  RoomCore,
  emptyRoom,
  cleanName,
  cleanChatText,
  sanitiseRules,
  pickAutoMove,
  TURN_LIMIT_MS,
  MAX_SEATS,
  RATE_LIMIT,
  type Outbound,
} from './room-core.ts';
import { DEFAULT_RULES, legalMoves, applyMove } from './shed.ts';
import { makeRoomCode, isValidCode, CODE_ALPHABET } from './protocol.ts';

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

/** A room with a controllable clock and predictable ids. */
function makeRoom() {
  let clock = 1_000_000;
  let counter = 0;
  let rnd = 0.5;
  const core = new RoomCore(emptyRoom('BCDF'), {
    now: () => clock,
    random: () => rnd,
    newId: () => `id${++counter}`,
  });
  return {
    core,
    advance: (ms: number) => {
      clock += ms;
    },
    setRandom: (v: number) => {
      rnd = v;
    },
  };
}

function to(out: Outbound[], conn: string) {
  return out.filter((o) => o.conn === conn).map((o) => o.msg);
}
function first<T>(out: Outbound[], conn: string, t: string): T {
  const msg = to(out, conn).find((m) => (m as { t: string }).t === t);
  if (!msg) throw new Error(`no ${t} message for ${conn}`);
  return msg as T;
}

/** Seat two players and start a game. */
function started() {
  const r = makeRoom();
  const a = r.core.handle('cA', { t: 'join', name: 'Milan' });
  const welcomeA = first<{ token: string; seatId: string }>(a, 'cA', 'welcome');
  const b = r.core.handle('cB', { t: 'join', name: 'Sam' });
  const welcomeB = first<{ token: string; seatId: string }>(b, 'cB', 'welcome');
  r.core.handle('cA', { t: 'rules', patch: { swapPhase: false } });
  const out = r.core.handle('cA', { t: 'start' });
  return { ...r, welcomeA, welcomeB, out };
}

// ---------------------------------------------------------------------------

console.log('\nroom codes');

test('codes are four chars from the safe alphabet', () => {
  for (let i = 0; i < 200; i++) {
    const code = makeRoomCode(Math.random);
    eq(code.length, 4, 'length');
    assert(isValidCode(code), `valid: ${code}`);
  }
});

test('the alphabet has no vowels, so no code can spell a word', () => {
  for (const ch of 'AEIOU') assert(!CODE_ALPHABET.includes(ch), `found ${ch}`);
});

test('lookalike characters are excluded', () => {
  // 0/O, 1/I/L, 5/S and 2/Z are the pairs that get misread or misheard
  // when someone is reading a code out across a noisy table.
  for (const ch of '0O1ILS5Z') {
    assert(!CODE_ALPHABET.includes(ch), `ambiguous character ${ch} in alphabet`);
  }
  assert(CODE_ALPHABET.length >= 20, 'still enough characters to go round');
});

console.log('\njoining');

test('first player in is the host', () => {
  const { core } = makeRoom();
  const out = core.handle('cA', { t: 'join', name: 'Milan' });
  const w = first<{ host: boolean; token: string }>(out, 'cA', 'welcome');
  assert(w.host, 'host flag');
  assert(w.token.length > 0, 'got a token');
  eq(core.room.seats.length, 1, 'seated');
});

test('second player is not the host', () => {
  const { core } = makeRoom();
  core.handle('cA', { t: 'join', name: 'Milan' });
  const out = core.handle('cB', { t: 'join', name: 'Sam' });
  assert(!first<{ host: boolean }>(out, 'cB', 'welcome').host, 'not host');
});

test('everyone in the lobby sees the roster', () => {
  const { core } = makeRoom();
  core.handle('cA', { t: 'join', name: 'Milan' });
  const out = core.handle('cB', { t: 'join', name: 'Sam' });
  const lobby = first<{ seats: unknown[] }>(out, 'cA', 'lobby');
  eq(lobby.seats.length, 2, 'both listed');
});

test('the room fills up and then turns people away', () => {
  const { core } = makeRoom();
  for (let i = 0; i < MAX_SEATS; i++) {
    core.handle(`c${i}`, { t: 'join', name: `P${i}` });
  }
  const out = core.handle('cX', { t: 'join', name: 'Late' });
  eq(first<{ message: string }>(out, 'cX', 'error').message, 'Room is full', 'rejected');
});

test('names are trimmed and capped', () => {
  eq(cleanName('   Milan   '), 'Milan', 'trimmed');
  eq(cleanName('a'.repeat(50)).length, 16, 'capped');
  eq(cleanName('Mi   lan'), 'Mi lan', 'whitespace collapsed');
  eq(cleanName(42), '', 'non-string');
});

console.log('\nreconnecting');

test('a saved token gets your seat back mid-game', () => {
  const r = started();
  const seatId = r.welcomeA.seatId;
  r.core.disconnect('cA');
  assert(r.core.room.seats.some((s) => s.id === seatId), 'seat held during a game');

  const out = r.core.handle('cA2', { t: 'join', name: 'Milan', token: r.welcomeA.token });
  const w = first<{ seatId: string }>(out, 'cA2', 'welcome');
  eq(w.seatId, seatId, 'same seat');
  assert(
    to(out, 'cA2').some((m) => (m as { t: string }).t === 'state'),
    'gets the game state straight away',
  );
});

test('without the token you cannot get into a running game', () => {
  const r = started();
  const out = r.core.handle('cZ', { t: 'join', name: 'Chancer' });
  assert(
    first<{ message: string }>(out, 'cZ', 'error').message.includes('already started'),
    'turned away',
  );
});

test('a wrong token is not a way in', () => {
  const r = started();
  const out = r.core.handle('cZ', { t: 'join', name: 'Chancer', token: 'not-a-real-token' });
  assert(to(out, 'cZ').some((m) => (m as { t: string }).t === 'error'), 'rejected');
  eq(r.core.room.seats.length, 2, 'no extra seat');
});

test('leaving the lobby frees the seat, leaving a game does not', () => {
  const { core } = makeRoom();
  core.handle('cA', { t: 'join', name: 'Milan' });
  core.handle('cB', { t: 'join', name: 'Sam' });
  core.disconnect('cB');
  eq(core.room.seats.length, 1, 'lobby seat released');

  const r = started();
  r.core.disconnect('cB');
  eq(r.core.room.seats.length, 2, 'in-game seat held');
});

test('opening a second tab moves you rather than cloning you', () => {
  const { core } = makeRoom();
  const out = core.handle('cA', { t: 'join', name: 'Milan' });
  const token = first<{ token: string }>(out, 'cA', 'welcome').token;
  core.handle('cA2', { t: 'join', name: 'Milan', token });
  eq(core.room.seats.length, 1, 'still one seat');
  eq(core.room.seats[0].connId, 'cA2', 'latest socket owns it');
});

console.log('\nauthority');

test('only the host can start', () => {
  const { core } = makeRoom();
  core.handle('cA', { t: 'join', name: 'Milan' });
  core.handle('cB', { t: 'join', name: 'Sam' });
  const out = core.handle('cB', { t: 'start' });
  assert(
    first<{ message: string }>(out, 'cB', 'error').message.includes('host'),
    'refused',
  );
  eq(core.room.phase, 'lobby', 'still in the lobby');
});

test('only the host can change house rules', () => {
  const { core } = makeRoom();
  core.handle('cA', { t: 'join', name: 'Milan' });
  core.handle('cB', { t: 'join', name: 'Sam' });
  core.handle('cB', { t: 'rules', patch: { eightSkips: true } });
  eq(core.room.rules.eightSkips, DEFAULT_RULES.eightSkips, 'unchanged');
  core.handle('cA', { t: 'rules', patch: { eightSkips: true } });
  eq(core.room.rules.eightSkips, true, 'host may');
});

test('you cannot start on your own', () => {
  const { core } = makeRoom();
  core.handle('cA', { t: 'join', name: 'Milan' });
  const out = core.handle('cA', { t: 'start' });
  assert(to(out, 'cA').some((m) => (m as { t: string }).t === 'error'), 'refused');
});

test('rules lock once the game is running', () => {
  const r = started();
  const out = r.core.handle('cA', { t: 'rules', patch: { eightSkips: true } });
  assert(
    first<{ message: string }>(out, 'cA', 'error').message.includes('locked'),
    'refused',
  );
});

test('the host role moves on when the host leaves', () => {
  const { core } = makeRoom();
  core.handle('cA', { t: 'join', name: 'Milan' });
  core.handle('cB', { t: 'join', name: 'Sam' });
  core.handle('cC', { t: 'join', name: 'Alex' });
  core.disconnect('cA');
  const host = core.room.seats.find((s) => s.host);
  assert(host && host.connId !== null, 'a connected player took over');
});

test('a stranger cannot send moves', () => {
  const r = started();
  const out = r.core.handle('cZ', { t: 'move', move: { type: 'pickup' } });
  assert(
    first<{ message: string }>(out, 'cZ', 'error').message.includes('Join'),
    'refused',
  );
});

test('you cannot move on someone else s turn', () => {
  const r = started();
  const game = r.core.room.game!;
  const waiting = game.players[(game.currentPlayer + 1) % 2].id;
  const conn = r.core.room.seats.find((s) => s.id === waiting)!.connId!;
  const out = r.core.handle(conn, { t: 'move', move: { type: 'pickup' } });
  assert(to(out, conn).some((m) => (m as { t: string }).t === 'error'), 'refused');
});

test('an illegal move is rejected without disturbing anyone else', () => {
  const r = started();
  const game = r.core.room.game!;
  const turn = game.players[game.currentPlayer].id;
  const conn = r.core.room.seats.find((s) => s.id === turn)!.connId!;
  const before = JSON.stringify(r.core.room.game);
  const out = r.core.handle(conn, { t: 'move', move: { type: 'play', cardIds: ['XX'] } });
  eq(out.length, 1, 'only the offender hears about it');
  eq(out[0].conn, conn, 'and it goes to them');
  eq(JSON.stringify(r.core.room.game), before, 'game untouched');
});

console.log('\nprivacy');

test('nobody is sent anyone else s cards', () => {
  const r = started();
  const game = r.core.room.game!;
  const out = r.core.broadcast();

  for (const seat of r.core.room.seats) {
    const json = JSON.stringify(first(out, seat.connId!, 'state'));
    for (const other of game.players) {
      if (other.id === seat.id) continue;
      for (const card of other.hand) {
        assert(!json.includes(`"${card.id}"`), `leaked ${card.id} to ${seat.name}`);
      }
    }
    for (const player of game.players) {
      for (const card of player.faceDown) {
        assert(!json.includes(`"${card.id}"`), `leaked blind card ${card.id}`);
      }
    }
    for (const card of game.deck) {
      assert(!json.includes(`"${card.id}"`), `leaked deck card ${card.id}`);
    }
  }
});

test('tokens are never broadcast to the room', () => {
  const r = started();
  const json = JSON.stringify(r.core.broadcast());
  for (const seat of r.core.room.seats) {
    assert(!json.includes(seat.token), `leaked ${seat.name}'s token`);
  }
});

console.log('\nflood protection');

test('a hammering client gets throttled', () => {
  const { core } = makeRoom();
  core.handle('cA', { t: 'join', name: 'Milan' });
  let throttled = false;
  for (let i = 0; i < RATE_LIMIT.max + 5; i++) {
    const out = core.handle('cA', { t: 'ping' });
    if (to(out, 'cA').some((m) => (m as { t: string; message?: string }).t === 'error')) {
      throttled = true;
    }
  }
  assert(throttled, 'should have been throttled');
});

test('garbage in does not take the room down', () => {
  const { core } = makeRoom();
  core.handle('cA', { t: 'join', name: 'Milan' });
  for (const junk of [null, 42, 'hello', {}, { t: 99 }, { t: 'nope' }, []]) {
    const out = core.handle('cA', junk);
    assert(to(out, 'cA').some((m) => (m as { t: string }).t === 'error'), `handled ${JSON.stringify(junk)}`);
  }
  eq(core.room.seats.length, 1, 'room intact');
});

test('rule patches off the wire are clamped', () => {
  const dodgy = {
    ...DEFAULT_RULES,
    handSize: 999,
    faceDownSize: -4,
    tenBurns: 'yes' as unknown as boolean,
    startingPlayer: 'whoever' as unknown as never,
  };
  const clean = sanitiseRules(dodgy);
  eq(clean.handSize, DEFAULT_RULES.handSize, 'hand size clamped');
  eq(clean.faceDownSize, DEFAULT_RULES.faceDownSize, 'face-down clamped');
  eq(clean.tenBurns, DEFAULT_RULES.tenBurns, 'non-boolean rejected');
  eq(clean.startingPlayer, DEFAULT_RULES.startingPlayer, 'bad enum rejected');
});

console.log('\nautoplay');

test('nothing happens before the clock runs out', () => {
  const r = started();
  const before = JSON.stringify(r.core.room.game);
  r.advance(TURN_LIMIT_MS - 1000);
  const { out, nextAlarmMs } = r.core.tick();
  eq(out.length, 0, 'nothing happened');
  eq(JSON.stringify(r.core.room.game), before, 'game untouched');
  assert(nextAlarmMs !== null && nextAlarmMs > 0, 'checks back later');
});

test('a connected player who dawdles is played for too', () => {
  const r = started();
  const game = r.core.room.game!;
  r.advance(TURN_LIMIT_MS + 1);
  const { out } = r.core.tick();
  assert(out.length > 0, 'the table moved on');
  assert(r.core.room.game!.turn > game.turn, 'a move was made');
});

test('a dropped player is played for on the same clock', () => {
  const r = started();
  const game = r.core.room.game!;
  const turn = game.players[game.currentPlayer].id;
  const conn = r.core.room.seats.find((s) => s.id === turn)!.connId!;
  r.core.disconnect(conn);

  r.advance(TURN_LIMIT_MS - 1000);
  eq(r.core.tick().out.length, 0, 'still waiting');

  r.advance(2000);
  assert(r.core.tick().out.length > 0, 'played for them');
  assert(r.core.room.game!.turn > game.turn, 'the game moved on');
});

test('the clock resets when someone plays', () => {
  const r = started();
  const game = r.core.room.game!;
  r.advance(TURN_LIMIT_MS - 2000);
  const nearlyUp = r.core.msLeft()!;
  const turn = game.players[game.currentPlayer].id;
  const conn = r.core.room.seats.find((s) => s.id === turn)!.connId!;
  const move = legalMoves(game, turn)[0];
  r.core.handle(conn, { t: 'move', move });
  assert(r.core.msLeft()! > nearlyUp, 'a fresh 45 seconds for the next player');
});

test('every state message carries the countdown', () => {
  const r = started();
  const out = r.core.broadcast();
  for (const o of out) {
    const msg = o.msg as { t: string; msLeft?: number | null };
    eq(msg.t, 'state', 'state message');
    assert(typeof msg.msLeft === 'number', 'has a countdown');
  }
});

test('the clock stops once the game is over', () => {
  const r = started();
  const g = r.core.room.game!;
  g.phase = 'finished';
  eq(r.core.msLeft(), null, 'no countdown');
  eq(r.core.alarmDelay(), null, 'no alarm');
});

test('a swap phase nobody finishes is locked in when the clock runs out', () => {
  const r = makeRoom();
  r.core.handle('cA', { t: 'join', name: 'Milan' });
  r.core.handle('cB', { t: 'join', name: 'Sam' });
  r.core.handle('cA', { t: 'start' });
  eq(r.core.room.game!.phase, 'swap', 'starts in the swap phase');
  assert(r.core.msLeft() !== null, 'the swap phase has a clock');

  // One player locks in, the other walks off without doing so.
  r.core.handle('cA', { t: 'move', move: { type: 'ready' } });
  r.core.disconnect('cB');
  eq(r.core.room.game!.phase, 'swap', 'still waiting on Sam');

  r.advance(TURN_LIMIT_MS + 1);
  assert(r.core.tick().out.length > 0, 'the table moved on');
  eq(r.core.room.game!.phase, 'playing', 'play has begun');
  assert(r.core.msLeft() !== null, 'and the first turn is on the clock');
});

test('one player swapping does not reset the swap clock for everyone', () => {
  const r = makeRoom();
  r.core.handle('cA', { t: 'join', name: 'Milan' });
  r.core.handle('cB', { t: 'join', name: 'Sam' });
  r.core.handle('cA', { t: 'start' });
  r.advance(TURN_LIMIT_MS - 5000);
  const before = r.core.msLeft()!;
  const seatA = r.core.room.seats[0].id;
  const swap = legalMoves(r.core.room.game!, seatA).find((m) => m.type === 'swap')!;
  r.core.handle('cA', { t: 'move', move: swap });
  eq(r.core.msLeft(), before, 'same clock');
});

test('autoplay hangs on to the good cards', () => {
  const r = started();
  const game = r.core.room.game!;
  const player = game.players[game.currentPlayer];
  // Force a hand where the dumb-but-not-self-sabotaging choice is obvious.
  player.hand = [
    { id: 'S10', rank: 10, suit: 'S' },
    { id: 'D2', rank: 2, suit: 'D' },
    { id: 'H6', rank: 6, suit: 'H' },
  ];
  game.pile = [];
  const move = pickAutoMove(game, player.id);
  assert(move && move.type === 'play', 'played something');
  eq((move as { cardIds: string[] }).cardIds[0], 'H6', 'kept the 2 and the 10 back');
});

test('autoplay picks up when it has to', () => {
  const r = started();
  const game = r.core.room.game!;
  const player = game.players[game.currentPlayer];
  player.hand = [{ id: 'H4', rank: 4, suit: 'H' }];
  player.faceUp = [];
  game.pile = [{ id: 'SK', rank: 13, suit: 'S' }];
  eq(pickAutoMove(game, player.id)?.type, 'pickup', 'took the pile');
});

test('autoplay always returns something legal', () => {
  const r = started();
  let game = r.core.room.game!;
  for (let i = 0; i < 400 && game.phase !== 'finished'; i++) {
    const id = game.players[game.currentPlayer].id;
    const move = pickAutoMove(game, id);
    assert(move !== null, 'found a move');
    const legal = legalMoves(game, id);
    assert(
      legal.some((m) => JSON.stringify(m) === JSON.stringify(move)),
      'the chosen move is in the legal set',
    );
    game = applyMove(game, id, move!);
  }
});

console.log('\nrestart');

test('the host can deal again, and the missing are dropped', () => {
  const r = started();
  r.core.disconnect('cB');
  const out = r.core.handle('cA', { t: 'restart' });
  eq(r.core.room.phase, 'lobby', 'back to the lobby');
  eq(r.core.room.game, null, 'game cleared');
  eq(r.core.room.seats.length, 1, 'the absent lose their seat');
  assert(to(out, 'cA').some((m) => (m as { t: string }).t === 'lobby'), 'told about it');
});

console.log('\nchat');

test('chat fans out to every connected seat, using the server-held name', () => {
  const r = started();
  const out = r.core.handle('cA', { t: 'chat', text: 'gg' });
  eq(out.length, 2, 'both players hear it');
  for (const o of out) {
    const msg = o.msg as { t: string; message: { name: string; text: string; seatId: string } };
    eq(msg.t, 'chat', 'chat message');
    eq(msg.message.text, 'gg', 'text carried through');
    eq(msg.message.name, 'Milan', 'name comes from the seat, not the client');
    eq(msg.message.seatId, r.welcomeA.seatId, 'attributed to the right seat');
  }
});

test('a name in the chat payload cannot spoof the sender', () => {
  const r = started();
  const out = r.core.handle('cA', {
    t: 'chat',
    text: 'hi',
    name: 'Definitely Not Milan',
  } as never);
  const msg = out[0].msg as { message: { name: string } };
  eq(msg.message.name, 'Milan', 'server-held name wins regardless of what the client sends');
});

test('empty or whitespace-only chat is silently dropped', () => {
  const r = started();
  eq(r.core.handle('cA', { t: 'chat', text: '   ' }).length, 0, 'whitespace dropped');
  eq(r.core.handle('cA', { t: 'chat', text: '' }).length, 0, 'empty dropped');
});

test('chat is capped in length', () => {
  eq(cleanChatText('a'.repeat(500)).length, 240, 'capped at 240');
  eq(cleanChatText('  spaced   out  '), 'spaced out', 'whitespace collapsed and trimmed');
  eq(cleanChatText(42), '', 'non-string rejected');
});

test('a stranger cannot send chat', () => {
  const r = started();
  const out = r.core.handle('cZ', { t: 'chat', text: 'hello' });
  assert(
    (out[0].msg as { t: string; message?: string }).message?.includes('Join'),
    'refused',
  );
});

test('only connected seats receive chat, not seats mid-reconnect', () => {
  const r = started();
  r.core.disconnect('cB');
  const out = r.core.handle('cA', { t: 'chat', text: 'anyone there' });
  eq(out.length, 1, 'only the connected sender');
  eq(out[0].conn, 'cA', 'sent to the right connection');
});

test('chat never touches persisted room state', () => {
  const r = started();
  const before = JSON.stringify(r.core.room);
  r.core.handle('cA', { t: 'chat', text: 'this should not be saved' });
  eq(JSON.stringify(r.core.room), before, 'room state untouched by chat');
});

console.log(`\n${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
