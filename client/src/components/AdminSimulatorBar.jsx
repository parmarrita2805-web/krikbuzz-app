import React, { useState } from 'react';
import { Pause, Play, RotateCcw, Shield, StepForward } from 'lucide-react';
import { api } from '../api';

export default function AdminSimulatorBar({ matchId, scorecard }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');

  async function runAction(payload, label) {
    setBusy(true);
    setMsg('');
    try {
      await api.simulate(matchId, payload);
      setMsg(label);
      setTimeout(() => setMsg(''), 2000);
    } catch (err) {
      setMsg(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="admin-bar" role="region" aria-label="Admin Simulator Controls">
      <div className="admin-bar-title">
        <Shield size={15} aria-hidden="true" />
        <span>Admin Simulator</span>
        {msg && <span style={{ fontWeight: 500, color: '#475569' }}>· {msg}</span>}
      </div>
      <div className="admin-controls">
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={busy}
          onClick={() => runAction({ action: 'step' }, 'Bowled 1 ball')}
        >
          <StepForward size={14} aria-hidden="true" /> Ball
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={busy}
          onClick={() => runAction({ action: 'step', force: '6' }, 'Forced SIX')}
        >
          6
        </button>
        <button
          type="button"
          className="btn btn-danger btn-sm"
          disabled={busy}
          onClick={() => runAction({ action: 'step', force: 'W' }, 'Forced WICKET')}
        >
          W
        </button>
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={busy}
          onClick={() => runAction({ action: 'step', force: 'WD' }, 'Forced WIDE')}
        >
          WD
        </button>
        {scorecard?.simRunning ? (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            disabled={busy}
            onClick={() => runAction({ action: 'stop' }, 'Paused')}
          >
            <Pause size={14} aria-hidden="true" /> Pause
          </button>
        ) : (
          <button
            type="button"
            className="btn btn-primary btn-sm"
            disabled={busy}
            onClick={() => runAction({ action: 'start' }, 'Started')}
          >
            <Play size={14} aria-hidden="true" /> Resume
          </button>
        )}
        <button
          type="button"
          className="btn btn-ghost btn-sm"
          disabled={busy}
          onClick={() => runAction({ action: 'reset' }, 'New round')}
        >
          <RotateCcw size={14} aria-hidden="true" /> Reset
        </button>
      </div>
    </div>
  );
}
