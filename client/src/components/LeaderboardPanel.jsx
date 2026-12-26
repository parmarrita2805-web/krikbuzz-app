import React from 'react';
import { Trophy } from 'lucide-react';

export default function LeaderboardPanel({ leaderboard, currentUserId }) {
  return (
    <section className="card" aria-label="Live Predictions Leaderboard">
      <div className="card-header">
        <h2>
          <Trophy size={16} color="#ca8a04" aria-hidden="true" />
          Leaderboard
        </h2>
        <span className="muted-pill tabular">{leaderboard.length} fans</span>
      </div>

      {leaderboard.length === 0 ? (
        <div className="empty-state">
          No scored predictions yet. Pick the next over's runs bucket to top the board!
        </div>
      ) : (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th style={{ width: 42 }}>#</th>
                <th>Fan</th>
                <th className="num">Exact</th>
                <th className="num">Pts</th>
              </tr>
            </thead>
            <tbody>
              {leaderboard.map((row) => (
                <tr
                  key={row.userId}
                  style={
                    currentUserId && row.userId === currentUserId
                      ? { background: 'var(--turf-100)' }
                      : undefined
                  }
                >
                  <td>
                    <span
                      className={`rank-badge ${
                        row.rank <= 3 ? `top${row.rank}` : ''
                      }`}
                    >
                      {row.rank}
                    </span>
                  </td>
                  <td>
                    <strong>{row.name}</strong>
                    {row.scoredCount > 0 && (
                      <span className="batter-dismissal">
                        {row.scoredCount} scored · {row.adjacentHits} close
                      </span>
                    )}
                  </td>
                  <td className="num tabular">{row.exactHits}</td>
                  <td className="num tabular">
                    <strong>{row.points}</strong>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
