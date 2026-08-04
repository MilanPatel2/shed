import { RULE_COPY } from './Lobby.tsx';
import type { RuleConfig } from '../../shed.ts';

interface RulesModalProps {
  rules: RuleConfig | null;
  /** Extra context before the rules — used on the join screen, where
   *  there's no table yet to explain house rules for. */
  intro?: string;
  onClose: () => void;
}

export function RulesModal({ rules, intro, onClose }: RulesModalProps) {
  const active = rules ? RULE_COPY.filter(({ key }) => rules[key] === true) : [];

  return (
    <div className="sheet-overlay" onClick={onClose}>
      <div className="sheet" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <h2 className="sheet-title">How to play</h2>
          <button type="button" className="sheet-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <div className="sheet-body">
          {intro && <p className="rules-p">{intro}</p>}

          <p className="rules-p">
            Get rid of every card and you're safe. Whoever's still holding cards when
            everyone else is out is left holding the cards.
          </p>

          {rules && (
            <p className="rules-p">
              You start with {rules.handSize} in hand, {rules.faceUpSize} face up in
              front of you, and {rules.faceDownSize} face down underneath those.
              {rules.swapPhase &&
                ' Before play begins, you can swap cards between your hand and your face-up row.'}
            </p>
          )}

          <p className="rules-p">
            On your turn, play a card equal to or higher than the top of the pile. Can't
            go? Pick up the whole pile into your hand. Once your hand is empty, play from
            your face-up cards, then your face-down ones — those are a gamble, since you
            can't see what you're turning over until it lands.
          </p>

          {active.length > 0 && (
            <>
              <h3 className="rules-h3">House rules at this table</h3>
              <ul className="rules-list">
                {active.map(({ key, name, desc }) => (
                  <li key={key}>
                    <span className="rules-list-name">{name}.</span> {desc}
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
