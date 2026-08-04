import { useEffect, useRef, useState } from 'react';
import type { ChatMsg, ClientMsg } from '../../protocol.ts';

interface ChatPanelProps {
  messages: ChatMsg[];
  youSeatId: string | null;
  send: (msg: ClientMsg) => void;
  onClose: () => void;
}

const MAX_LEN = 240;

export function ChatPanel({ messages, youSeatId, send, onClose }: ChatPanelProps) {
  const [text, setText] = useState('');
  const listRef = useRef<HTMLDivElement>(null);

  // New messages push the view down to the latest one, same as any chat app.
  useEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [messages.length]);

  const submit = () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    send({ t: 'chat', text: trimmed });
    setText('');
  };

  return (
    <div className="sheet-overlay" onClick={onClose}>
      <div className="sheet sheet-chat" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <h2 className="sheet-title">Chat</h2>
          <button type="button" className="sheet-close" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <div className="chat-list" ref={listRef}>
          {messages.length === 0 && (
            <p className="chat-empty">Nothing yet. Say something to the table.</p>
          )}
          {messages.map((m) => (
            <div key={m.id} className={`chat-msg ${m.seatId === youSeatId ? 'chat-msg-you' : ''}`}>
              <span className="chat-msg-name">{m.seatId === youSeatId ? 'You' : m.name}</span>
              <span className="chat-msg-text">{m.text}</span>
            </div>
          ))}
        </div>

        <div className="chat-input-row">
          <input
            className="field-input chat-input"
            value={text}
            maxLength={MAX_LEN}
            placeholder="Message the table"
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submit();
            }}
          />
          <button
            type="button"
            className="btn btn-red chat-send"
            disabled={!text.trim()}
            onClick={submit}
          >
            Send
          </button>
        </div>
      </div>
    </div>
  );
}
