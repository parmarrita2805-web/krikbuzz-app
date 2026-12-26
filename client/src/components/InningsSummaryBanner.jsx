import React from 'react';
import { Sparkles } from 'lucide-react';

export default function InningsSummaryBanner({ summaries }) {
  if (!summaries || summaries.length === 0) return null;
  const latest = summaries[summaries.length - 1];

  return (
    <section className="summary-banner" aria-label="AI Innings Summary">
      <div className="summary-header">
        <div className="summary-title">
          <Sparkles size={15} aria-hidden="true" />
          Innings {latest.innings} AI Highlights · {latest.scoreLine}
        </div>
        <span className="muted-pill">{latest.source}</span>
      </div>
      <ul className="summary-list">
        {(latest.highlights || []).map((item, i) => (
          <li key={i}>{item}</li>
        ))}
      </ul>
    </section>
  );
}
