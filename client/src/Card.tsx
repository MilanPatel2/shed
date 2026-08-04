import type { Card as CardData } from '../../shed.ts';

const SUIT_GLYPH: Record<string, string> = { C: '♣', D: '♦', H: '♥', S: '♠' };
const SUIT_NAME: Record<string, string> = {
  C: 'clubs',
  D: 'diamonds',
  H: 'hearts',
  S: 'spades',
};
const RANK_NAME: Record<number, string> = {
  11: 'jack',
  12: 'queen',
  13: 'king',
  14: 'ace',
};

function rankText(rank: number): string {
  return RANK_NAME[rank] ?? String(rank);
}

export function cardFace(card: CardData): string {
  const r = card.rank >= 11 ? { 11: 'J', 12: 'Q', 13: 'K', 14: 'A' }[card.rank]! : String(card.rank);
  return r;
}

interface CardProps {
  card: CardData;
  size?: 'normal' | 'small' | 'pile';
  /** Set by the server's legalMoves, never worked out here. */
  playable?: boolean;
  picked?: boolean;
  burning?: boolean;
  /** Plays a brief entrance animation — for a card that's just landed on the pile. */
  landing?: boolean;
  /** Local, optimistic feedback: this card was just tapped to play, fired
   *  before the server has replied, so it never sits there looking inert. */
  exiting?: boolean;
  onClick?: () => void;
}

export function Card({
  card,
  size = 'normal',
  playable,
  picked,
  burning,
  landing,
  exiting,
  onClick,
}: CardProps) {
  const red = card.suit === 'D' || card.suit === 'H';
  const classes = [
    'card',
    size === 'small' ? 'card-small' : '',
    size === 'pile' ? 'card-pile' : '',
    red ? 'card-red' : 'card-black',
    onClick ? (playable ? 'card-live' : 'card-dead') : '',
    picked ? 'card-picked' : '',
    burning ? 'card-burning' : '',
    landing ? 'card-landing' : '',
    exiting ? 'card-exit' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const label = `${rankText(card.rank)} of ${SUIT_NAME[card.suit]}${
    onClick && !playable ? ', cannot be played' : ''
  }`;

  const content = (
    <>
      <span className="card-rank">{cardFace(card)}</span>
      <span className="card-suit">{SUIT_GLYPH[card.suit]}</span>
    </>
  );

  if (!onClick) {
    return (
      <div className={classes} role="img" aria-label={label}>
        {content}
      </div>
    );
  }

  return (
    <button
      type="button"
      className={classes}
      onClick={onClick}
      disabled={!playable || exiting}
      aria-pressed={picked}
      aria-label={label}
    >
      {content}
    </button>
  );
}

interface BackProps {
  size?: 'normal' | 'small';
  playable?: boolean;
  /** Pulses while waiting to hear back what this card actually was. */
  anticipating?: boolean;
  onClick?: () => void;
  label?: string;
}

export function CardBack({ size = 'normal', playable, anticipating, onClick, label }: BackProps) {
  const classes = [
    'card',
    'card-back',
    size === 'small' ? 'card-small' : '',
    onClick ? (playable ? 'card-live' : 'card-dead') : '',
    anticipating ? 'card-anticipate' : '',
  ]
    .filter(Boolean)
    .join(' ');

  if (!onClick) {
    return <div className={classes} role="img" aria-label={label ?? 'face-down card'} />;
  }
  return (
    <button
      type="button"
      className={classes}
      onClick={onClick}
      disabled={!playable || anticipating}
      aria-label={label ?? 'turn over a face-down card'}
    />
  );
}
