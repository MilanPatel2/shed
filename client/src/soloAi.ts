/**
 * The solo-mode opponent. Pure decision logic — given a state and its own
 * player id, returns the move it wants to make. No UI, no timers, testable
 * on its own.
 *
 * Deliberately reads only what a real player at the table would legitimately
 * know: its own hand, its own face-up row, and the shared pile. It never
 * looks at the human's hand or either player's face-down cards — those stay
 * genuinely hidden, the same as they are from a real opponent.
 */

import {
  activeZone,
  legalMoves,
  type GameState,
  type Move,
} from '../../shed.ts';

/**
 * Roughly how a competent-but-not-perfect player behaves:
 *  - Take a winning move the instant one exists, no hesitation.
 *  - Otherwise, hold 2s and 10s back as an escape hatch for later rather
 *    than spending them the moment they're legal.
 *  - Among what's left, clear the lowest cards first — a low card left in
 *    hand is dead weight once the pile gets high, so get rid of it early.
 *  - When several copies of a rank are playable together, play all of them
 *    — fewer cards left beats holding a matched set back.
 *  - A forced blind flip is pure chance; there's nothing to optimise, so it
 *    just takes whichever one legalMoves offers.
 */
export function pickMediumMove(state: GameState, playerId: string): Move | null {
  const moves = legalMoves(state, playerId);
  if (moves.length === 0) return null;

  const player = state.players.find((p) => p.id === playerId);
  if (!player) return null;

  const plays = moves.filter((m): m is Extract<Move, { type: 'play' }> => m.type === 'play');

  if (plays.length > 0) {
    const zone = activeZone(player);
    const pool = zone === 'faceUp' ? player.faceUp : player.hand;

    const rankOf = (m: Extract<Move, { type: 'play' }>): number =>
      pool.find((c) => c.id === m.cardIds[0])?.rank ?? 0;

    const isWild = (rank: number): boolean =>
      (state.rules.twoResets && rank === 2) || (state.rules.tenBurns && rank === 10);

    // A play that leaves nothing left anywhere wins outright — take it
    // over any other consideration.
    const winner = plays.find((m) => {
      const handAfter = zone === 'hand' ? player.hand.length - m.cardIds.length : player.hand.length;
      const faceUpAfter =
        zone === 'faceUp' ? player.faceUp.length - m.cardIds.length : player.faceUp.length;
      return handAfter === 0 && faceUpAfter === 0 && player.faceDown.length === 0;
    });
    if (winner) return winner;

    const scored = plays.map((m) => {
      const rank = rankOf(m);
      return { move: m, wild: isWild(rank) ? 1 : 0, rank, count: m.cardIds.length };
    });
    // Non-wilds before wilds, then lowest rank, then most copies at once.
    scored.sort((a, b) => a.wild - b.wild || a.rank - b.rank || b.count - a.count);
    return scored[0].move;
  }

  const blind = moves.find((m) => m.type === 'playBlind');
  if (blind) return blind;

  return moves.find((m) => m.type === 'pickup') ?? moves[0];
}
