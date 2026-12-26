import React, { useEffect, useState } from 'react';
import { Lock, Target } from 'lucide-react';
import { api } from '../api';

const BUCKETS = [
  { id: '0-5', label: '0–5 runs', sub: 'Tight over' },
  { id: '6-10', label: '6–10 runs', sub: 'Steady over' },
  { id: '11+', label: '11+ runs', sub: 'Big over' },
];

export default function PredictionsPanel({ matchId, scorecard, user, onRequireAuth }) {
  const [myPreds, setMyPreds] = useState([]);
  const [selectedBucket, setSelectedBucket] = useState('6-10');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const windowInfo = scorecard?.predictionWindow;
  const targetInnings = windowInfo?.innings || scorecard?.currentInnings || 1;
  const targetOver = windowInfo?.over || null;

  useEffect(() => {
    let active = true;
    api
      .getPredictions(matchId)
      .then((res) => {
        if (active) setMyPreds(res.predictions || []);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [matchId, user?.id, scorecard?.round, scorecard?.overs]);

  const alreadyPredicted = targetOver
    ? myPreds.find((p) => p.innings === targetInnings && p.over === targetOver)
    : null;

  async function handleSubmit() {
    if (!user) {
      onRequireAuth();
      return;
    }
    if (!targetOver) return;

    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await api.submitPrediction(matchId, {
        innings: targetInnings,
        over: targetOver,
        bucket: selectedBucket,
      });
      setMyPreds((prev) => [...prev, res.prediction]);
      setFeedback({ type: 'info', text: `Locked in ${selectedBucket} for Inn ${targetInnings}, Over ${targetOver}!` });
    } catch (err) {
      setFeedback({ type: 'error', text: err.message });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <section className="card" aria-label="Over Run Predictions">
      <div className="card-header">
        <h2>
          <Target size={16} color="var(--turf-600)" aria-hidden="true" />
          Over Predictor
        </h2>
        <span className="muted-pill">10 exact · 3 close</span>
      </div>

      <div className="card-body">
        {feedback && (
          <div className={`notice-banner ${feedback.type}`} role="alert">
            {feedback.text}
          </div>
        )}

        {!targetOver || scorecard?.status === 'completed' ? (
          <div className="empty-state" style={{ padding: '14px 8px' }}>
            <Lock size={18} style={{ marginBottom: 4 }} aria-hidden="true" />
            <div>All overs in this innings are currently locked or completed.</div>
          </div>
        ) : (
          <>
            <div style={{ fontSize: '0.86rem', color: 'var(--text-secondary)' }}>
              Predict total runs in{' '}
              <strong style={{ color: 'var(--text-primary)' }}>
                Innings {targetInnings}, Over {targetOver}
              </strong>
              {windowInfo?.lockedOver && (
                <span style={{ display: 'block', fontSize: '0.76rem', color: 'var(--text-muted)', marginTop: 2 }}>
                  Over {windowInfo.lockedOver} is in progress and locked — predicting next over.
                </span>
              )}
            </div>

            <div className="bucket-grid" role="radiogroup" aria-label="Runs bucket">
              {BUCKETS.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  role="radio"
                  aria-checked={selectedBucket === b.id}
                  disabled={Boolean(alreadyPredicted) || submitting}
                  className={`bucket-btn ${selectedBucket === b.id ? 'selected' : ''}`}
                  onClick={() => setSelectedBucket(b.id)}
                >
                  <span className="bucket-val tabular">{b.id}</span>
                  <span className="bucket-sub">{b.sub}</span>
                </button>
              ))}
            </div>

            {alreadyPredicted ? (
              <div className="notice-banner info" style={{ marginBottom: 0 }}>
                <Lock size={14} aria-hidden="true" />
                Predicted <strong className="tabular">{alreadyPredicted.bucket}</strong> for Over {targetOver}. Waiting for over to finish.
              </div>
            ) : (
              <button
                type="button"
                className="btn btn-primary"
                style={{ width: '100%' }}
                disabled={submitting}
                onClick={handleSubmit}
              >
                {user
                  ? submitting
                    ? 'Locking prediction...'
                    : `Predict ${selectedBucket} for Over ${targetOver}`
                  : 'Sign in to predict'}
              </button>
            )}
          </>
        )}

        {user && myPreds.length > 0 && (
          <div className="pred-history">
            <div style={{ fontSize: '0.75rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--text-muted)' }}>
              Your Picks (Round #{scorecard?.round})
            </div>
            {[...myPreds].reverse().slice(0, 6).map((p) => {
              let badgeClass = 'wait';
              let badgeText = 'Pending';
              if (p.status === 'scored') {
                if (p.pointsAwarded === 10) {
                  badgeClass = 'win';
                  badgeText = '+10 pts';
                } else if (p.pointsAwarded === 3) {
                  badgeClass = 'close';
                  badgeText = '+3 pts';
                } else {
                  badgeClass = 'miss';
                  badgeText = '0 pts';
                }
              }
              return (
                <div key={`${p.innings}-${p.over}`} className="pred-item">
                  <span>
                    Inn {p.innings} · Ov {p.over}: <strong className="tabular">{p.bucket}</strong>
                    {p.status === 'scored' && (
                      <span style={{ color: 'var(--text-muted)', marginLeft: 6 }}>
                        (actual {p.actualRuns} → {p.actualBucket})
                      </span>
                    )}
                  </span>
                  <span className={`pts-badge tabular ${badgeClass}`}>{badgeText}</span>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </section>
  );
}
