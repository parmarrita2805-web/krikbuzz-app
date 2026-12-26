import React, { useState } from 'react';
import { ClipboardList } from 'lucide-react';

export default function ScorecardTable({ scorecard }) {
  const [selectedInn, setSelectedInn] = useState(null);
  if (!scorecard) {
    return (
      <section className="card">
        <div className="empty-state">Scorecard loading...</div>
      </section>
    );
  }

  const innNum = selectedInn || scorecard.currentInnings || 1;
  const inn = scorecard.innings?.[innNum];
  const hasInn2 = (scorecard.innings?.[2]?.legalBalls || 0) > 0 || scorecard.currentInnings === 2;

  return (
    <section className="card" aria-label="Detailed Match Scorecard">
      <div className="card-header">
        <h2>
          <ClipboardList size={16} color="var(--turf-600)" aria-hidden="true" />
          Full Scorecard
        </h2>
        <span className="muted-pill tabular">
          {inn.battingTeam} {inn.runs}/{inn.wickets} ({inn.overs})
        </span>
      </div>

      <div className="card-body">
        <div className="innings-toggle" role="tablist" aria-label="Select innings">
          <button
            role="tab"
            aria-selected={innNum === 1}
            className={`btn btn-sm ${innNum === 1 ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => setSelectedInn(1)}
          >
            1st Inn · {scorecard.teamA.code}
          </button>
          <button
            role="tab"
            aria-selected={innNum === 2}
            disabled={!hasInn2}
            className={`btn btn-sm ${innNum === 2 ? 'btn-primary' : 'btn-ghost'}`}
            onClick={() => setSelectedInn(2)}
          >
            2nd Inn · {scorecard.teamB.code}
          </button>
        </div>

        {inn.batters.length === 0 ? (
          <div className="empty-state">No batting entries recorded in innings {innNum} yet.</div>
        ) : (
          <>
            <div className="table-wrap" style={{ marginBottom: 16 }}>
              <table>
                <thead>
                  <tr>
                    <th>Batter</th>
                    <th className="num">R</th>
                    <th className="num">B</th>
                    <th className="num">4s</th>
                    <th className="num">6s</th>
                    <th className="num">SR</th>
                  </tr>
                </thead>
                <tbody>
                  {inn.batters.map((b) => (
                    <tr key={b.name}>
                      <td>
                        <strong>{b.name}{!b.out ? '*' : ''}</strong>
                        <span className="batter-dismissal">{b.dismissal}</span>
                      </td>
                      <td className="num tabular"><strong>{b.runs}</strong></td>
                      <td className="num tabular">{b.balls}</td>
                      <td className="num tabular">{b.fours}</td>
                      <td className="num tabular">{b.sixes}</td>
                      <td className="num tabular">{b.strikeRate}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                fontSize: '0.8rem',
                color: 'var(--text-secondary)',
                padding: '8px 10px',
                background: 'var(--surface-muted)',
                borderRadius: 8,
                marginBottom: 16,
              }}
            >
              <span>
                Extras: <strong className="tabular">{inn.extras.total}</strong> (w {inn.extras.wides}, nb {inn.extras.noBalls})
              </span>
              <span>
                Run Rate: <strong className="tabular">{inn.runRate}</strong>
              </span>
            </div>

            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>Bowler</th>
                    <th className="num">O</th>
                    <th className="num">R</th>
                    <th className="num">W</th>
                    <th className="num">Econ</th>
                  </tr>
                </thead>
                <tbody>
                  {inn.bowlers.map((bw) => (
                    <tr key={bw.name}>
                      <td><strong>{bw.name}</strong></td>
                      <td className="num tabular">{bw.overs}</td>
                      <td className="num tabular">{bw.runsConceded}</td>
                      <td className="num tabular"><strong>{bw.wickets}</strong></td>
                      <td className="num tabular">{bw.economy}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
