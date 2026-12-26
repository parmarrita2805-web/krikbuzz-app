import React, { useRef, useState } from 'react';
import { Mic, MicOff, Send, Sparkles } from 'lucide-react';
import { api } from '../api';

const SUGGESTED = [
  'Who is the top scorer?',
  'Who is the top bowler?',
  'What is the run rate?',
  'Tell me about the last over',
  'What is the weather?',
];

export default function AskMatchPanel({ matchId }) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [history, setHistory] = useState([]);
  const [error, setError] = useState(null);
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef(null);

  const SpeechRecognition =
    typeof window !== 'undefined'
      ? window.SpeechRecognition || window.webkitSpeechRecognition
      : null;

  async function ask(qText) {
    const cleaned = qText.trim();
    if (!cleaned) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.askMatch(matchId, cleaned);
      setHistory((prev) => [
        {
          id: Date.now(),
          question: cleaned,
          answer: res.answer,
          refused: res.refused,
          source: res.source,
          asOfSeq: res.asOfSeq,
        },
        ...prev,
      ].slice(0, 12));
      setQuestion('');
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  function handleSubmit(e) {
    e.preventDefault();
    ask(question);
  }

  function toggleVoice() {
    if (!SpeechRecognition) {
      setError('Voice input is not supported in this browser. Try Chrome or Edge.');
      return;
    }
    if (listening) {
      recognitionRef.current?.stop();
      setListening(false);
      return;
    }

    const rec = new SpeechRecognition();
    rec.lang = 'en-IN';
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    rec.onresult = (event) => {
      const transcript = event.results?.[0]?.[0]?.transcript || '';
      if (transcript) {
        setQuestion(transcript);
        ask(transcript);
      }
    };
    rec.onerror = () => {
      setListening(false);
      setError('Could not capture voice input. Please try again.');
    };
    rec.onend = () => setListening(false);
    recognitionRef.current = rec;
    setListening(true);
    setError(null);
    rec.start();
  }

  return (
    <section className="card" aria-label="Ask the match grounded AI Q&A">
      <div className="card-header">
        <h2>
          <Sparkles size={16} color="var(--turf-600)" aria-hidden="true" />
          Ask the Match
        </h2>
        <span className="muted-pill">Strictly grounded</span>
      </div>

      <div className="card-body">
        <div className="chip-row" aria-label="Suggested questions">
          {SUGGESTED.map((s) => (
            <button
              key={s}
              type="button"
              className="suggest-chip"
              onClick={() => ask(s)}
              disabled={loading}
            >
              {s}
            </button>
          ))}
        </div>

        {error && (
          <div className="notice-banner error" role="alert">
            {error}
          </div>
        )}

        {history.length === 0 ? (
          <div className="empty-state" style={{ padding: '16px 8px' }}>
            Ask about top scorer, wickets, run rate, or a player — our AI only cites verified match data and refuses anything it can't prove.
          </div>
        ) : (
          <div className="ask-history" aria-live="polite">
            {history.map((item) => (
              <div key={item.id} className="ask-qa">
                <div className="ask-q">Q: {item.question}</div>
                <div className={`ask-a ${item.refused ? 'refused' : ''}`}>
                  {item.answer}
                </div>
                <div className="ask-source tabular">
                  {item.refused ? 'Guardrail refusal' : 'Verified data'} · {item.source} · as of ball #{item.asOfSeq}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <form className="composer" onSubmit={handleSubmit}>
        <label htmlFor="ask-input" className="sr-only">
          Ask a question about the match
        </label>
        <input
          id="ask-input"
          type="text"
          className="text-input"
          placeholder="Ask about score, batters, overs..."
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
        />
        <button
          type="button"
          className={`btn btn-ghost icon-btn mic-btn ${listening ? 'listening' : ''}`}
          onClick={toggleVoice}
          title={listening ? 'Stop voice input' : 'Voice Ask (Bonus)'}
          aria-label={listening ? 'Stop voice input' : 'Ask with voice'}
        >
          {listening ? <MicOff size={16} aria-hidden="true" /> : <Mic size={16} aria-hidden="true" />}
        </button>
        <button
          type="submit"
          className="btn btn-primary"
          disabled={loading}
          aria-label="Ask question"
        >
          <Send size={15} aria-hidden="true" />
          <span>{loading ? '...' : 'Ask'}</span>
        </button>
      </form>
    </section>
  );
}
