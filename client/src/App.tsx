import { useEffect, useRef, useState } from 'react';
import { Lobby } from './Lobby.tsx';
import { RulesModal } from './RulesModal.tsx';
import { ChatPanel } from './ChatPanel.tsx';
import { Table } from './Table.tsx';
import { Solo } from './Solo.tsx';
import { Card } from './Card.tsx';
import { forgetRoom, useRoom } from './useRoom.ts';
import { isValidCode } from '../../protocol.ts';

const NAME_KEY = 'shed:name';

/** The room code lives in the URL, so the whole thing is one shareable link. */
function codeFromUrl(): string | null {
  const code = new URLSearchParams(location.search).get('r')?.toUpperCase() ?? '';
  return isValidCode(code) ? code : null;
}

function soloFromUrl(): boolean {
  return new URLSearchParams(location.search).get('solo') === '1';
}

export default function App() {
  const [code, setCode] = useState<string | null>(codeFromUrl);
  const [solo, setSolo] = useState<boolean>(soloFromUrl);
  const [name, setName] = useState(() => localStorage.getItem(NAME_KEY) ?? '');

  useEffect(() => {
    const back = () => {
      setCode(codeFromUrl());
      setSolo(soloFromUrl());
    };
    window.addEventListener('popstate', back);
    return () => window.removeEventListener('popstate', back);
  }, []);

  const enter = (next: string) => {
    localStorage.setItem(NAME_KEY, name.trim());
    history.pushState({}, '', `?r=${next}`);
    setCode(next);
  };

  const enterSolo = () => {
    localStorage.setItem(NAME_KEY, name.trim());
    history.pushState({}, '', '?solo=1');
    setSolo(true);
  };

  const leave = () => {
    if (code) forgetRoom(code);
    history.pushState({}, '', location.pathname);
    setCode(null);
  };

  const leaveSolo = () => {
    history.pushState({}, '', location.pathname);
    setSolo(false);
  };

  if (solo) return <Solo name={name} onLeave={leaveSolo} />;
  if (!code) return <Join name={name} setName={setName} enter={enter} enterSolo={enterSolo} />;
  return <Room code={code} name={name} leave={leave} />;
}

// ---------------------------------------------------------------------------

interface JoinProps {
  name: string;
  setName: (v: string) => void;
  enter: (code: string) => void;
  enterSolo: () => void;
}

type Step = 'choose' | 'create' | 'join';

function Join({ name, setName, enter, enterSolo }: JoinProps) {
  const [step, setStep] = useState<Step>('choose');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [showAbout, setShowAbout] = useState(false);

  const named = name.trim().length > 0;

  const host = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const res = await fetch('/api/rooms', { method: 'POST' });
      if (!res.ok) throw new Error('no room');
      const { code } = (await res.json()) as { code: string };
      enter(code);
    } catch {
      setProblem('Could not open a room. Check your signal and try again.');
      setBusy(false);
    }
  };

  return (
    <div className="app">
      <div className="join">
        <div className="join-head">
          <h1 className="wordmark">
            SHIT
            <span>HEAD</span>
          </h1>
          <button
            type="button"
            className="help-btn"
            onClick={() => setShowAbout(true)}
            aria-label="What is this?"
          >
            ?
          </button>
        </div>

        {showAbout && (
          <RulesModal
            rules={null}
            intro={
              `Shithead is a card game for two or more — get rid of every card and you're ` +
              `safe, whoever's left holding cards is out of luck. Everyone plays on their ` +
              `own phone: type your name below${name.trim() ? ` — you're playing as ${name.trim()}` : ''}, ` +
              `then either start a table and read the code out, or type in a code someone's ` +
              `given you.`
            }
            onClose={() => setShowAbout(false)}
          />
        )}

        {step === 'choose' && (
          <>
            <div className="hero-fan" aria-hidden="true">
              <Card card={{ id: 'hero-1', rank: 14, suit: 'S' }} />
              <Card card={{ id: 'hero-2', rank: 10, suit: 'H' }} />
              <Card card={{ id: 'hero-3', rank: 2, suit: 'D' }} />
            </div>
            <p className="tagline">
              For when the pub has no cards. Everyone plays on their own phone.
            </p>
            <div className="rule" />
            <button type="button" className="btn btn-red" onClick={() => setStep('create')}>
              Start a table
            </button>
            <button type="button" className="btn btn-ghost" onClick={() => setStep('join')}>
              Join a table
            </button>
            <button type="button" className="text-link" onClick={enterSolo}>
              Or play solo against the computer
            </button>
          </>
        )}

        {step === 'create' && (
          <>
            <p className="tagline">
              You'll get a code to read out. Everyone else types it in.
            </p>
            <div className="rule" />
            <label className="field">
              <span className="field-label">Your name</span>
              <input
                className="field-input"
                value={name}
                maxLength={16}
                autoFocus
                autoComplete="nickname"
                placeholder="Your name"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <button type="button" className="btn btn-red" disabled={!named || busy} onClick={host}>
              {busy ? 'Opening…' : 'Create the table'}
            </button>
            {problem && <p className="banner">{problem}</p>}
            <button type="button" className="back" onClick={() => setStep('choose')}>
              Back
            </button>
          </>
        )}

        {step === 'join' && (
          <>
            <p className="tagline">Ask whoever started the table for the code.</p>
            <div className="rule" />
            <label className="field">
              <span className="field-label">Your name</span>
              <input
                className="field-input"
                value={name}
                maxLength={16}
                autoFocus
                autoComplete="nickname"
                placeholder="Your name"
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label className="field">
              <span className="field-label">Room code</span>
              <input
                className="field-input field-code"
                value={typed}
                maxLength={4}
                inputMode="text"
                autoCapitalize="characters"
                autoCorrect="off"
                autoComplete="off"
                placeholder="CODE"
                onChange={(e) => setTyped(e.target.value.toUpperCase().slice(0, 4))}
              />
            </label>
            <button
              type="button"
              className="btn btn-red"
              disabled={!named || !isValidCode(typed)}
              onClick={() => enter(typed)}
            >
              Sit down
            </button>
            {typed.length === 4 && !isValidCode(typed) && (
              <p className="banner banner-quiet">
                That isn't a code we hand out. Codes have no vowels and no O, I, L, S or Z.
              </p>
            )}
            <button type="button" className="back" onClick={() => setStep('choose')}>
              Back
            </button>
          </>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function Room({ code, name, leave }: { code: string; name: string; leave: () => void }) {
  const room = useRoom(code, name);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [showChat, setShowChat] = useState(false);
  // Tracked by the id of the last message seen, not a count: the list is
  // capped, so a count stops moving once it's full, and messages that
  // arrive while the panel is open have been read.
  const lastSeenChat = useRef<string | null>(null);
  if (showChat && room.chatMessages.length > 0) {
    lastSeenChat.current = room.chatMessages[room.chatMessages.length - 1].id;
  }
  const seenIndex = room.chatMessages.findIndex((m) => m.id === lastSeenChat.current);
  const unreadChat = showChat ? 0 : room.chatMessages.length - (seenIndex + 1);

  const openChat = () => setShowChat(true);

  const wire =
    room.status === 'live'
      ? 'Connected'
      : room.status === 'connecting'
        ? 'Connecting…'
        : room.status === 'rejected'
          ? 'Locked'
          : 'Reconnecting…';

  // Leaving forfeits the seat, and a game already under way won't let you
  // back in — too costly for a stray thumb, so mid-game it takes two taps.
  const inPlay = room.view !== null && room.view.phase !== 'finished';

  const tapLeave = () => {
    if (!inPlay || confirmLeave) {
      leave();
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
            <p className="topbar-label">Room</p>
            <p className="topbar-code">{room.code || code}</p>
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
          <span className={`wire wire-${room.status}`}>{wire}</span>
          <div className="topbar-buttons">
            <button type="button" className="chat-btn" onClick={openChat}>
              Chat
              {unreadChat > 0 && <span className="chat-badge">{unreadChat}</span>}
            </button>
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

      {showRules && <RulesModal rules={room.rules} onClose={() => setShowRules(false)} />}
      {showChat && (
        <ChatPanel
          messages={room.chatMessages}
          youSeatId={room.seatId}
          send={room.send}
          onClose={() => setShowChat(false)}
        />
      )}

      {room.status === 'dropped' && (
        <p className="banner">
          Lost the connection. Your seat is being held — this will pick itself back up.
        </p>
      )}

      {room.status === 'rejected' && (
        <p className="banner">
          {room.error} Start a new table, or get someone to deal you in next round.
        </p>
      )}

      {room.error && room.status !== 'rejected' && (
        <p className="banner banner-quiet" onClick={room.dismissError}>
          {room.error}
        </p>
      )}

      {room.view ? (
        <Table
          view={room.view}
          seats={room.seats}
          host={room.host}
          secondsLeft={room.secondsLeft}
          send={room.send}
        />
      ) : (
        <Lobby
          code={room.code || code}
          seats={room.seats}
          rules={room.rules}
          host={room.host}
          canStart={room.canStart}
          send={room.send}
        />
      )}
    </div>
  );
}
