import { useEffect, useRef, useState } from 'react';
import { Table } from './Table.tsx';
import { RulesModal } from './RulesModal.tsx';
import { pickMediumMove } from './soloAi.ts';
import { DEFAULT_RULES, createGame, applyMove, viewFor, type GameState } from '../../shed.ts';
import type { ClientMsg } from '../../protocol.ts';

const YOU = 'you';
const AI = 'ai';

/** A little variance so the computer doesn't move on a robotic metronome. */
function thinkTime(): number {
  return 550 + Math.random() * 550;
}

function fresh(name: string, seed: number): GameState {
  return createGame(
    [
      { id: YOU, name: name || 'You' },
      { id: AI, name: 'Computer' },
    ],
    DEFAULT_RULES,
    seed,
  );
}

/**
 * Same shape of state the multiplayer Table/RulesModal already expect, but
 * driven by a local GameState instead of a WebSocket — so those components
 * don't need to know or care that there's no server on the other end.
 */
function useSoloGame(name: string) {
  const [state, setState] = useState<GameState>(() => fresh(name, Date.now() & 0x7fffffff));
  const seedRef = useRef(1);

  // Runs the AI's move whenever it's genuinely its turn — including chained
  // turns after a burn, which just re-triggers this on the next state change.
  useEffect(() => {
    const aiPlayer = state.players.find((p) => p.id === AI);
    if (!aiPlayer) return;

    const aiTurnInSwap = state.phase === 'swap' && !aiPlayer.ready;
    const aiTurnInPlay = state.phase === 'playing' && state.players[state.currentPlayer].id === AI;
    if (!aiTurnInSwap && !aiTurnInPlay) return;

    const timer = setTimeout(() => {
      setState((prev) => {
        if (prev.phase === 'swap') {
          const p = prev.players.find((pl) => pl.id === AI);
          if (!p || p.ready) return prev;
          return applyMove(prev, AI, { type: 'ready' });
        }
        if (prev.phase !== 'playing' || prev.players[prev.currentPlayer].id !== AI) return prev;
        const move = pickMediumMove(prev, AI);
        if (!move) return prev;
        return applyMove(prev, AI, move);
      });
    }, thinkTime());

    return () => clearTimeout(timer);
  }, [state]);

  const send = (msg: ClientMsg) => {
    if (msg.t === 'move') {
      setState((prev) => {
        try {
          return applyMove(prev, YOU, msg.move);
        } catch {
          return prev; // illegal move offered by a stale UI state — ignore rather than crash
        }
      });
      return;
    }
    if (msg.t === 'restart') {
      seedRef.current += 1;
      setState(fresh(name, (Date.now() + seedRef.current) & 0x7fffffff));
    }
    // Chat and rule-editing don't apply to a solo game against the computer.
  };

  const seats = state.players.map((p) => ({
    id: p.id,
    name: p.name,
    connected: true,
    host: p.id === YOU,
  }));

  return { view: viewFor(state, YOU), seats, send };
}

export function Solo({ name, onLeave }: { name: string; onLeave: () => void }) {
  const { view, seats, send } = useSoloGame(name);
  const [showRules, setShowRules] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);

  const inPlay = view.phase !== 'finished';
  const tapLeave = () => {
    if (!inPlay || confirmLeave) {
      onLeave();
      return;
    }
    setConfirmLeave(true);
    setTimeout(() => setConfirmLeave(false), 3000);
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="topbar-left">
          <div>
            <p className="topbar-label">Playing</p>
            <p className="topbar-code">Solo</p>
          </div>
          <button
            type="button"
            className="help-btn"
            onClick={() => setShowRules(true)}
            aria-label="How to play"
          >
            ?
          </button>
        </div>
        <div className="topbar-right">
          <div className="topbar-buttons">
            <button
              type="button"
              className={`leave ${confirmLeave ? 'leave-armed' : ''}`}
              onClick={tapLeave}
            >
              {confirmLeave ? 'Tap to confirm' : 'Leave'}
            </button>
          </div>
        </div>
      </header>

      {showRules && <RulesModal rules={view.rules} onClose={() => setShowRules(false)} />}

      <Table view={view} seats={seats} host secondsLeft={null} send={send} />
    </div>
  );
}
