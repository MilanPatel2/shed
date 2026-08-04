import type { ClientMsg, LobbySeat } from '../../protocol.ts';
import type { RuleConfig } from '../../shed.ts';

/** Plain-language house rules. The keys match RuleConfig exactly. */
export const RULE_COPY: { key: keyof RuleConfig; name: string; desc: string }[] = [
  { key: 'twoResets', name: 'Twos reset', desc: 'A 2 goes on anything and starts the pile again.' },
  { key: 'tenBurns', name: 'Tens burn', desc: 'A 10 goes on anything and clears the pile.' },
  {
    key: 'sevenForcesLower',
    name: 'Sevens go down',
    desc: 'After a 7 the next player has to play 7 or lower.',
  },
  { key: 'eightSkips', name: 'Eights skip', desc: 'An 8 misses out the next player.' },
  {
    key: 'threeIsInvisible',
    name: 'Threes are see-through',
    desc: 'A 3 takes the value of whatever is under it.',
  },
  {
    key: 'fourOfAKindBurns',
    name: 'Four of a kind burns',
    desc: 'Four matching cards on top clears the pile.',
  },
  {
    key: 'burnGrantsExtraTurn',
    name: 'Burn and go again',
    desc: 'Clearing the pile gives you another turn.',
  },
  {
    key: 'swapPhase',
    name: 'Swap before you start',
    desc: 'Trade cards between your hand and your face-up row first.',
  },
];

interface LobbyProps {
  code: string;
  seats: LobbySeat[];
  rules: RuleConfig | null;
  host: boolean;
  canStart: boolean;
  send: (msg: ClientMsg) => void;
}

export function Lobby({ code, seats, rules, host, canStart, send }: LobbyProps) {
  return (
    <div className="lobby">
      <div>
        <p className="topbar-label">Room code</p>
        <p className="bigcode">{code}</p>
        <p className="bigcode-hint">
          {seats.length < 2
            ? 'Read this out. Everyone types it on their own phone.'
            : `${seats.length} in. Read the code out if anyone else wants a seat.`}
        </p>
      </div>

      <ul className="seats">
        {seats.map((seat) => (
          <li key={seat.id} className="seat">
            <span className="seat-name">{seat.name}</span>
            {seat.host && <span className="seat-tag seat-host">Host</span>}
            {!seat.connected && <span className="seat-tag seat-away">Away</span>}
          </li>
        ))}
      </ul>

      {rules && (
        <div className="rules">
          <h2 className="rules-head">House rules</h2>
          <p className="rules-note">
            {host
              ? 'Settle these now, not halfway through a round.'
              : 'The host sets these.'}
          </p>
          {RULE_COPY.map(({ key, name, desc }) => {
            const on = Boolean(rules[key]);
            return (
              <button
                type="button"
                key={key}
                className={`toggle ${on ? 'toggle-on' : ''}`}
                disabled={!host}
                aria-pressed={on}
                onClick={() => send({ t: 'rules', patch: { [key]: !on } })}
              >
                <span className="toggle-box" aria-hidden="true" />
                <span className="toggle-text">
                  <span className="toggle-name">{name}</span>
                  <br />
                  <span className="toggle-desc">{desc}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}

      <div className="lobby-actions">
        {host ? (
          <button
            type="button"
            className="btn btn-red"
            disabled={!canStart}
            onClick={() => send({ t: 'start' })}
          >
            {canStart ? 'Deal' : 'Waiting for one more'}
          </button>
        ) : (
          <p className="bigcode-hint">Waiting for the host to deal.</p>
        )}
      </div>
    </div>
  );
}
