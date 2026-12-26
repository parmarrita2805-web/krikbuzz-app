const config = require('./config');
const { normalizeBallRow, buildScorecard } = require('./scorecard');

const WICKET_KINDS = ['caught', 'bowled', 'lbw', 'caught behind', 'run out', 'stumped'];

function pickWeightedOutcome() {
  const r = Math.random();
  if (r < 0.27) return { label: '0', runsBatter: 0, extras: 0, extraType: null, isLegal: 1, isWicket: 0 };
  if (r < 0.56) return { label: '1', runsBatter: 1, extras: 0, extraType: null, isLegal: 1, isWicket: 0 };
  if (r < 0.67) return { label: '2', runsBatter: 2, extras: 0, extraType: null, isLegal: 1, isWicket: 0 };
  if (r < 0.69) return { label: '3', runsBatter: 3, extras: 0, extraType: null, isLegal: 1, isWicket: 0 };
  if (r < 0.81) return { label: '4', runsBatter: 4, extras: 0, extraType: null, isLegal: 1, isWicket: 0 };
  if (r < 0.88) return { label: '6', runsBatter: 6, extras: 0, extraType: null, isLegal: 1, isWicket: 0 };
  if (r < 0.94) return { label: 'W', runsBatter: 0, extras: 0, extraType: null, isLegal: 1, isWicket: 1 };
  if (r < 0.98) return { label: 'WD', runsBatter: 0, extras: 1, extraType: 'WD', isLegal: 0, isWicket: 0 };
  return { label: 'NB', runsBatter: 0, extras: 1, extraType: 'NB', isLegal: 0, isWicket: 0 };
}

function outcomeFromForceCode(force) {
  const code = String(force || '').toUpperCase().trim();
  switch (code) {
    case '0': return { label: '0', runsBatter: 0, extras: 0, extraType: null, isLegal: 1, isWicket: 0 };
    case '1': return { label: '1', runsBatter: 1, extras: 0, extraType: null, isLegal: 1, isWicket: 0 };
    case '2': return { label: '2', runsBatter: 2, extras: 0, extraType: null, isLegal: 1, isWicket: 0 };
    case '3': return { label: '3', runsBatter: 3, extras: 0, extraType: null, isLegal: 1, isWicket: 0 };
    case '4': return { label: '4', runsBatter: 4, extras: 0, extraType: null, isLegal: 1, isWicket: 0 };
    case '6': return { label: '6', runsBatter: 6, extras: 0, extraType: null, isLegal: 1, isWicket: 0 };
    case 'W': return { label: 'W', runsBatter: 0, extras: 0, extraType: null, isLegal: 1, isWicket: 1 };
    case 'WD': return { label: 'WD', runsBatter: 0, extras: 1, extraType: 'WD', isLegal: 0, isWicket: 0 };
    case 'NB': return { label: 'NB', runsBatter: 0, extras: 1, extraType: 'NB', isLegal: 0, isWicket: 0 };
    default: return pickWeightedOutcome();
  }
}

function deriveBattingPair(inningsBalls, battersList) {
  // Replay strike rotation deterministically from persisted deliveries so simulator is stateless on restart
  if (inningsBalls.length === 0) {
    return { striker: battersList[0], nonStriker: battersList[1], nextBatterIdx: 2 };
  }

  let striker = battersList[0];
  let nonStriker = battersList[1];
  let nextIdx = 2;
  let lastOverIndex = 0;

  for (const b of inningsBalls) {
    // Rotate strike at end of each completed over
    if (b.overIndex > lastOverIndex) {
      [striker, nonStriker] = [nonStriker, striker];
      lastOverIndex = b.overIndex;
    }

    if (b.runsBatter % 2 === 1) {
      [striker, nonStriker] = [nonStriker, striker];
    }

    if (b.isWicket) {
      const incoming = battersList[nextIdx] || battersList[battersList.length - 1];
      nextIdx += 1;
      if (b.dismissedBatter === nonStriker) {
        nonStriker = incoming;
      } else {
        striker = incoming;
      }
    }
  }

  // If the last ball completed an over, rotate strike for the new over
  const legalCount = inningsBalls.filter((b) => b.isLegal).length;
  const lastBall = inningsBalls[inningsBalls.length - 1];
  if (lastBall.isLegal && legalCount % 6 === 0) {
    [striker, nonStriker] = [nonStriker, striker];
  }

  return { striker, nonStriker, nextBatterIdx: nextIdx };
}

function createSimulator({ db, wsHub, predictions, ai, onBallCommitted }) {
  const getMatch = db.prepare('SELECT * FROM matches WHERE id = ?');
  const getRoundBalls = db.prepare(
    'SELECT * FROM balls WHERE match_id = ? AND round = ? ORDER BY seq ASC'
  );
  const insertBall = db.prepare(`
    INSERT INTO balls (
      match_id, seq, round, innings, over_num, ball_in_over, is_legal,
      batter, non_striker, bowler, batting_team, bowling_team,
      runs_batter, extras, extra_type, total_runs,
      is_wicket, wicket_kind, dismissed_batter, label
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const updateBallCommentary = db.prepare(
    'UPDATE balls SET commentary = ?, commentary_source = ? WHERE match_id = ? AND seq = ?'
  );
  const updateMatchSeq = db.prepare(`
    UPDATE matches SET next_seq = ?, updated_at = datetime('now') WHERE id = ?
  `);
  const updateMatchState = db.prepare(`
    UPDATE matches
    SET status = ?, current_innings = ?, target = ?, result_text = ?, updated_at = datetime('now')
    WHERE id = ?
  `);
  const updateMatchRound = db.prepare(`
    UPDATE matches
    SET current_round = ?, current_innings = 1, status = 'live', target = NULL,
        result_text = NULL, updated_at = datetime('now')
    WHERE id = ?
  `);
  const setSimRunningStmt = db.prepare(
    "UPDATE matches SET sim_running = ?, updated_at = datetime('now') WHERE id = ?"
  );
  const insertSummaryStmt = db.prepare(`
    INSERT OR REPLACE INTO innings_summaries
      (match_id, round, innings, batting_team, score_line, highlights_json, source)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const timers = new Map();
  const breakTimers = new Map();

  function getScorecardForMatch(matchId) {
    const matchRow = getMatch.get(matchId);
    if (!matchRow) return null;
    const roundBalls = getRoundBalls.all(matchId, matchRow.current_round).map(normalizeBallRow);
    return buildScorecard(matchRow, roundBalls);
  }

  function scheduleRoundReset(matchId) {
    if (breakTimers.has(matchId)) return;
    const t = setTimeout(() => {
      breakTimers.delete(matchId);
      const row = getMatch.get(matchId);
      if (!row) return;
      if (row.status === 'innings_break') {
        updateMatchState.run('live', 2, row.target, null, matchId);
        wsHub.publish(matchId, {
          type: 'snapshot',
          scorecard: getScorecardForMatch(matchId),
        });
      } else if (row.status === 'completed') {
        // Loop forever while preserving strictly increasing seq!
        const nextRound = row.current_round + 1;
        updateMatchRound.run(nextRound, matchId);
        wsHub.publish(matchId, {
          type: 'snapshot',
          scorecard: getScorecardForMatch(matchId),
          event: 'new_match_loop',
        });
      }
    }, config.simBreakMs);
    t.unref?.();
    breakTimers.set(matchId, t);
  }

  async function generateAndBroadcastCommentary(matchId, ball) {
    try {
      const { commentary, source } = await ai.generateBallCommentary(ball);
      updateBallCommentary.run(commentary, source, matchId, ball.seq);
      wsHub.publish(matchId, {
        type: 'commentary',
        matchId,
        seq: ball.seq,
        commentary,
        source,
      });
    } catch {
      // Never allow AI commentary errors to affect the live feed
    }
  }

  async function generateAndBroadcastInningsSummary(matchId, round, inningsNum, scorecard) {
    try {
      const inn = scorecard.innings[inningsNum];
      const summary = await ai.generateInningsSummary(scorecard, inningsNum);
      const scoreLine = `${inn.battingTeam} ${inn.runs}/${inn.wickets} (${inn.overs} ov)`;
      insertSummaryStmt.run(
        matchId,
        round,
        inningsNum,
        inn.battingTeam,
        scoreLine,
        JSON.stringify(summary.highlights),
        summary.source
      );
      wsHub.publish(matchId, {
        type: 'innings_summary',
        matchId,
        round,
        innings: inningsNum,
        battingTeam: inn.battingTeam,
        scoreLine,
        highlights: summary.highlights,
        source: summary.source,
      });
    } catch {
      // Non-fatal
    }
  }

  function stepBall(matchId = 'demo', { force } = {}) {
    const matchRow = getMatch.get(matchId);
    if (!matchRow) return null;

    // If match is in innings break or completed and manual simulate is called, advance immediately
    if (matchRow.status === 'innings_break') {
      updateMatchState.run('live', 2, matchRow.target, null, matchId);
      return stepBall(matchId, { force });
    }
    if (matchRow.status === 'completed') {
      updateMatchRound.run(matchRow.current_round + 1, matchId);
      return stepBall(matchId, { force });
    }

    const teamA = JSON.parse(matchRow.team_a_json);
    const teamB = JSON.parse(matchRow.team_b_json);
    const innings = matchRow.current_innings;
    const batting = innings === 1 ? teamA : teamB;
    const bowling = innings === 1 ? teamB : teamA;

    const roundBallsRaw = getRoundBalls.all(matchId, matchRow.current_round);
    const roundBalls = roundBallsRaw.map(normalizeBallRow);
    const innBalls = roundBalls.filter((b) => b.innings === innings);

    const legalSoFar = innBalls.filter((b) => b.isLegal).length;
    const overNum = Math.floor(legalSoFar / 6);
    const legalInCurrentOver = legalSoFar % 6;

    const { striker, nonStriker } = deriveBattingPair(innBalls, batting.batters);
    const bowler = bowling.bowlers[overNum % bowling.bowlers.length];
    const outcome = force ? outcomeFromForceCode(force) : pickWeightedOutcome();
    const ballInOver = outcome.isLegal ? legalInCurrentOver + 1 : legalInCurrentOver;
    const totalRuns = outcome.runsBatter + outcome.extras;
    const wicketKind = outcome.isWicket
      ? WICKET_KINDS[Math.floor(Math.random() * WICKET_KINDS.length)]
      : null;
    const dismissedBatter = outcome.isWicket ? striker : null;

    const seq = matchRow.next_seq;

    // Wrap ball insert + seq bump + state update atomically
    db.exec('BEGIN IMMEDIATE');
    let insertedBall;
    let overCompleted = false;
    let scoredResult = null;
    let inningsEnded = false;
    let matchEnded = false;
    let inningsSummaryInfo = null;

    try {
      const info = insertBall.run(
        matchId,
        seq,
        matchRow.current_round,
        innings,
        overNum,
        ballInOver,
        outcome.isLegal,
        striker,
        nonStriker,
        bowler,
        batting.code,
        bowling.code,
        outcome.runsBatter,
        outcome.extras,
        outcome.extraType,
        totalRuns,
        outcome.isWicket,
        wicketKind,
        dismissedBatter,
        outcome.label
      );

      updateMatchSeq.run(seq + 1, matchId);

      const newLegalCount = legalSoFar + outcome.isLegal;
      const wicketsSoFar = innBalls.filter((b) => b.isWicket).length + outcome.isWicket;
      const runsSoFar = innBalls.reduce((sum, b) => sum + b.totalRuns, 0) + totalRuns;

      overCompleted = outcome.isLegal === 1 && newLegalCount % 6 === 0;
      if (overCompleted) {
        scoredResult = predictions.scoreCompletedOver(matchId, matchRow.current_round, innings, overNum);
      }

      const maxBalls = matchRow.max_overs * 6;
      if (innings === 1 && (wicketsSoFar >= 10 || newLegalCount >= maxBalls)) {
        inningsEnded = true;
        inningsSummaryInfo = { round: matchRow.current_round, innings: 1 };
        const target = runsSoFar + 1;
        updateMatchState.run('innings_break', 1, target, null, matchId);
      } else if (innings === 2) {
        const target = matchRow.target;
        if (target && runsSoFar >= target) {
          matchEnded = true;
          inningsSummaryInfo = { round: matchRow.current_round, innings: 2 };
          const wktsLeft = Math.max(1, 10 - wicketsSoFar);
          updateMatchState.run(
            'completed',
            2,
            target,
            `${batting.name} won by ${wktsLeft} wicket${wktsLeft === 1 ? '' : 's'}!`,
            matchId
          );
        } else if (wicketsSoFar >= 10 || newLegalCount >= maxBalls) {
          matchEnded = true;
          inningsSummaryInfo = { round: matchRow.current_round, innings: 2 };
          const diff = target ? target - 1 - runsSoFar : 0;
          const resultText =
            diff === 0
              ? 'Match Tied!'
              : `${bowling.name} won by ${diff} run${diff === 1 ? '' : 's'}!`;
          updateMatchState.run('completed', 2, target, resultText, matchId);
        }
      }

      db.exec('COMMIT');

      insertedBall = normalizeBallRow({
        id: Number(info.lastInsertRowid),
        match_id: matchId,
        seq,
        round: matchRow.current_round,
        innings,
        over_num: overNum,
        ball_in_over: ballInOver,
        is_legal: outcome.isLegal,
        batter: striker,
        non_striker: nonStriker,
        bowler,
        batting_team: batting.code,
        bowling_team: bowling.code,
        runs_batter: outcome.runsBatter,
        extras: outcome.extras,
        extra_type: outcome.extraType,
        total_runs: totalRuns,
        is_wicket: outcome.isWicket,
        wicket_kind: wicketKind,
        dismissed_batter: dismissedBatter,
        label: outcome.label,
        commentary: null,
        commentary_source: null,
        created_at: new Date().toISOString(),
      });
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }

    const scorecard = getScorecardForMatch(matchId);

    // 1. Immediately fan out ball over WebSocket (AI commentary NEVER blocks this!)
    wsHub.publish(matchId, {
      type: 'ball',
      matchId,
      seq: insertedBall.seq,
      ball: insertedBall,
      scorecard,
      overCompleted,
      scoredPredictions: scoredResult,
    });

    // 2. If over completed and predictions were scored, broadcast updated leaderboard
    if (overCompleted && scoredResult && scoredResult.scored > 0) {
      wsHub.publish(matchId, {
        type: 'leaderboard',
        matchId,
        leaderboard: predictions.getLeaderboard(matchId),
        lastScoredOver: {
          innings,
          over: overNum + 1,
          actualRuns: scoredResult.actualRuns,
          actualBucket: scoredResult.actualBucket,
        },
      });
    }

    // 3. Fire-and-forget grounded AI commentary (arrives as a non-blocking WS patch)
    generateAndBroadcastCommentary(matchId, insertedBall);

    // 4. Fire-and-forget G2 AI innings summary when an innings ends
    if (inningsEnded || matchEnded) {
      generateAndBroadcastInningsSummary(
        matchId,
        inningsSummaryInfo.round,
        inningsSummaryInfo.innings,
        scorecard
      );
      if (getMatch.get(matchId)?.sim_running) {
        scheduleRoundReset(matchId);
      }
    }

    if (onBallCommitted) onBallCommitted(insertedBall, scorecard);
    return { ball: insertedBall, scorecard, overCompleted, scoredResult };
  }

  function start(matchId = 'demo', intervalMs = config.simIntervalMs) {
    stop(matchId);
    setSimRunningStmt.run(1, matchId);
    const tick = () => {
      const row = getMatch.get(matchId);
      if (!row || !row.sim_running) return;
      if (row.status === 'live') {
        try {
          stepBall(matchId);
        } catch (err) {
          console.error('[simulator] stepBall error:', err.message);
        }
      } else if (row.status === 'innings_break' || row.status === 'completed') {
        scheduleRoundReset(matchId);
      }
    };
    const timer = setInterval(tick, intervalMs);
    timer.unref?.();
    timers.set(matchId, timer);
  }

  function stop(matchId = 'demo') {
    const existing = timers.get(matchId);
    if (existing) {
      clearInterval(existing);
      timers.delete(matchId);
    }
    const bt = breakTimers.get(matchId);
    if (bt) {
      clearTimeout(bt);
      breakTimers.delete(matchId);
    }
    setSimRunningStmt.run(0, matchId);
  }

  function stopAll() {
    for (const id of timers.keys()) {
      clearInterval(timers.get(id));
    }
    timers.clear();
    for (const id of breakTimers.keys()) {
      clearTimeout(breakTimers.get(id));
    }
    breakTimers.clear();
  }

  function resetMatch(matchId = 'demo') {
    const row = getMatch.get(matchId);
    if (!row) return null;
    updateMatchRound.run(row.current_round + 1, matchId);
    const scorecard = getScorecardForMatch(matchId);
    wsHub.publish(matchId, { type: 'snapshot', scorecard, event: 'admin_reset' });
    return scorecard;
  }

  return {
    stepBall,
    start,
    stop,
    stopAll,
    resetMatch,
    getScorecardForMatch,
  };
}

module.exports = { createSimulator };
