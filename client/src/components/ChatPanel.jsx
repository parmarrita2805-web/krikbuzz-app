import React, { useEffect, useRef, useState } from 'react';
import { MessageSquare, Send, ShieldAlert } from 'lucide-react';
import { api } from '../api';

export default function ChatPanel({ matchId, messages, user, onRequireAuth }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const streamRef = useRef(null);

  useEffect(() => {
    if (streamRef.current) {
      streamRef.current.scrollTop = streamRef.current.scrollHeight;
    }
  }, [messages.length]);

  async function handleSend(e) {
    e.preventDefault();
    if (!user) {
      onRequireAuth();
      return;
    }
    const trimmed = text.trim();
    if (!trimmed) return;

    setSending(true);
    setError(null);
    try {
      await api.sendChat(matchId, trimmed);
      setText('');
    } catch (err) {
      setError({
        status: err.status,
        text: err.message,
      });
    } finally {
      setSending(false);
    }
  }

  return (
    <section className="card" aria-label="Moderated Realtime Fan Chat">
      <div className="card-header">
        <h2>
          <MessageSquare size={16} color="var(--turf-600)" aria-hidden="true" />
          Fan Chat
        </h2>
        <span className="muted-pill">AI moderated · 5 / 10s</span>
      </div>

      <div className="chat-stream" ref={streamRef} role="log" aria-live="polite">
        {messages.length === 0 ? (
          <div className="empty-state">
            Stadium chat is quiet. Be the first to cheer your team!
          </div>
        ) : (
          messages.map((m) => (
            <div
              key={m.id}
              className={`chat-msg ${user && m.userId === user.id ? 'mine' : ''}`}
            >
              <div className="chat-meta">
                <span className="chat-author">{m.userName}</span>
                {m.userRole === 'admin' && <span className="admin-tag">Admin</span>}
              </div>
              <div className="chat-text">{m.text}</div>
            </div>
          ))
        )}
      </div>

      {error && (
        <div
          className={`notice-banner ${error.status === 429 ? 'warning' : 'error'}`}
          style={{ margin: '8px 12px 0' }}
          role="alert"
        >
          <ShieldAlert size={15} style={{ flexShrink: 0 }} aria-hidden="true" />
          <span>{error.text}</span>
        </div>
      )}

      <form className="composer" onSubmit={handleSend}>
        <label htmlFor="chat-input" className="sr-only">
          Send a chat message
        </label>
        <input
          id="chat-input"
          type="text"
          className="text-input"
          maxLength={300}
          placeholder={user ? 'Cheer, react, banter politely...' : 'Sign in to join the fan chat'}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <button
          type="submit"
          className="btn btn-primary"
          disabled={sending}
          aria-label="Send message"
        >
          <Send size={15} aria-hidden="true" />
          <span>{sending ? '...' : 'Send'}</span>
        </button>
      </form>
    </section>
  );
}
