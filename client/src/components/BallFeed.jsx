import React from 'react';
import { Radio, Sparkles } from 'lucide-react';
import { ballChipClass } from './ScoreboardHeader';

export default function BallFeed({ balls, loading, activeRound }) {
  // Show current round balls newest first; fall back to recent history if round just reset
  const currentRoundBalls = activeRound
    ? balls.filter((b) => b.round === activeRound)
    : balls;
  const displayBalls = [...(currentRoundBalls.length > 0 ? currentRoundBalls : balls)]
    .sort((a, b) => b.seq - a.seq)
    .slice(0, 40);

  return (
    <section className="card" aria-label="Ball-by-ball live commentary feed">
      <div className="card-header">
        <h2>
          <Radio size={16} color="var(--turf-600)" aria-hidden="true" />
          Ball-by-Ball Commentary
        </h2>
        <span className="muted-pill tabular">{displayBalls.length} shown</span>
      </div>

      {loading ? (
        <div className="card-body" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <div className="skeleton" style={{ width: '90%' }} />
          <div className="skeleton" style={{ width: '75%' }} />
          <div className="skeleton" style={{ width: '82%' }} />
        </div>
      ) : displayBalls.length === 0 ? (
        <div className="empty-state">
          No deliveries yet for this round. The live simulator bowls every few seconds!
        </div>
      ) : (
        <div className="ball-list" role="log" aria-live="polite" aria-relevant="additions">
          {displayBalls.map((ball, idx) => (
            <article
              key={ball.seq}
              className={`ball-row ${idx === 0 ? 'is-new' : ''}`}
            >
              <div className="ball-over tabular" title={`Sequence #${ball.seq}`}>
                {ball.overBall}
                <div style={{ fontSize: '0.66rem', color: 'var(--text-muted)', fontWeight: 500 }}>
                  #{ball.seq}
                </div>
              </div>

              <div>
                <span className={`ball-chip ${ballChipClass(ball)}`}>{ball.label}</span>
              </div>

              <div>
                <div className="ball-desc-top">
                  {ball.bowler} to {ball.batter}{' '}
                  <span style={{ color: 'var(--text-muted)', fontWeight: 500 }}>
                    · Inn {ball.innings}
                  </span>
                </div>
                {ball.commentary ? (
                  <p className="ball-commentary" style={{ margin: '3px 0 0' }}>
                    {ball.commentary}
                  </p>
                ) : (
                  <p className="ball-commentary pending" style={{ margin: '3px 0 0' }}>
                    <Sparkles
                      size={12}
                      style={{ display: 'inline', verticalAlign: '-2px', marginRight: 4 }}
                      aria-hidden="true"
                    />
                    Generating AI commentary...
                  </p>
                )}
              </div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
