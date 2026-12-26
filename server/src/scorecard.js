/**
 * Pure deterministic cricket scorecard & fact-extraction engine.
 * Every stat shown on the scoreboard and passed to the AI comes from this
 * single source of truth computed strictly from stored balls.
 */

function formatOvers(legalBalls) {
  const completed = Math.floor(legalBalls / 6);
  const rem = legalBalls % 6;
  return `${completed}.${rem}`;
}

function calcRunRate(runs, legalBalls) {
  if (legalBalls <= 0) return '0.00';
  return ((runs * 6) / legalBalls).toFixed(2);
}

function runsToBucket(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

function getBucketIndex(bucket) {
  return ['0-5', '6-10', '11+'].indexOf(bucket);
}

function normalizeBallRow(row) {
  return {
    id: row.id,
    matchId: row.match_id,
    seq: row.seq,
    round: row.round,
    innings: row.innings,
    over: row.over_num + 1,           // 1-indexed human-readable over
    overIndex: row.over_num,          // 0-indexed internal over
    ballInOver: row.ball_in_over,
    overBall: row.is_legal
      ? `${row.over_num}.${row.ball_in_over}`
      : `${row.over_num}.${row.ball_in_over}+`,
    isLegal: Boolean(row.is_legal),
    batter: row.batter,
    nonStriker: row.non_striker,
    bowler: row.bowler,
    battingTeam: row.batting_team,
    bowlingTeam: row.bowling_team,
    runsBatter: row.runs_batter,
    extras: row.extras,
    extraType: row.extra_type || null,
    totalRuns: row.total_runs,
    isWicket: Boolean(row.is_wicket),
    wicketKind: row.wicket_kind || null,
    dismissedBatter: row.dismissed_batter || null,
    label: row.label,
    commentary: row.commentary || null,
    commentarySource: row.commentary_source || null,
    createdAt: row.created_at,
  };
}

function computeInningsStats(balls, battingTeam, bowlingTeam, maxOvers) {
  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let extrasTotal = 0;
  let wides = 0;
  let noBalls = 0;
  let fours = 0;
  let sixes = 0;
  let dotBalls = 0;

  const battersMap = new Map();
  const bowlersMap = new Map();
  const oversMap = new Map();
  const fallOfWickets = [];

  const ensureBatter = (name) => {
    if (!battersMap.has(name)) {
      battersMap.set(name, {
        name,
        runs: 0,
        balls: 0,
        fours: 0,
        sixes: 0,
        out: false,
        dismissal: 'not out',
      });
    }
    return battersMap.get(name);
  };

  const ensureBowler = (name) => {
    if (!bowlersMap.has(name)) {
      bowlersMap.set(name, {
        name,
        legalBalls: 0,
        runsConceded: 0,
        wickets: 0,
        wides: 0,
        noBalls: 0,
        dots: 0,
      });
    }
    return bowlersMap.get(name);
  };

  let lastBall = null;
  for (const b of balls) {
    lastBall = b;
    runs += b.totalRuns;
    extrasTotal += b.extras;

    if (b.extraType === 'WD') wides += b.extras;
    if (b.extraType === 'NB') noBalls += 1;

    if (b.isLegal) {
      legalBalls += 1;
      if (b.totalRuns === 0 && !b.isWicket) dotBalls += 1;
    }

    const batter = ensureBatter(b.batter);
    ensureBatter(b.nonStriker);

    if (b.extraType !== 'WD') {
      // Wide does not count as a ball faced by the batter in cricket laws
      batter.balls += 1;
    }
    batter.runs += b.runsBatter;
    if (b.runsBatter === 4) {
      batter.fours += 1;
      fours += 1;
    }
    if (b.runsBatter === 6) {
      batter.sixes += 1;
      sixes += 1;
    }

    const bowler = ensureBowler(b.bowler);
    bowler.runsConceded += b.totalRuns;
    if (b.isLegal) {
      bowler.legalBalls += 1;
      if (b.totalRuns === 0) bowler.dots += 1;
    }
    if (b.extraType === 'WD') bowler.wides += 1;
    if (b.extraType === 'NB') bowler.noBalls += 1;

    if (b.isWicket) {
      wickets += 1;
      bowler.wickets += 1;
      const outName = b.dismissedBatter || b.batter;
      const outBatter = ensureBatter(outName);
      outBatter.out = true;
      outBatter.dismissal = `${b.wicketKind || 'caught'} b ${b.bowler}`;
      fallOfWickets.push({
        wicketNumber: wickets,
        runsAtFall: runs,
        over: formatOvers(legalBalls),
        batter: outName,
      });
    }

    if (!oversMap.has(b.overIndex)) {
      oversMap.set(b.overIndex, {
        over: b.overIndex + 1,
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        bowler: b.bowler,
        balls: [],
      });
    }
    const overEntry = oversMap.get(b.overIndex);
    overEntry.runs += b.totalRuns;
    if (b.isWicket) overEntry.wickets += 1;
    if (b.isLegal) overEntry.legalBalls += 1;
    overEntry.balls.push(b.label);
  }

  const batters = Array.from(battersMap.values()).map((bat) => ({
    ...bat,
    strikeRate: bat.balls > 0 ? ((bat.runs * 100) / bat.balls).toFixed(1) : '0.0',
  }));

  const bowlers = Array.from(bowlersMap.values()).map((bowl) => ({
    ...bowl,
    overs: formatOvers(bowl.legalBalls),
    economy: bowl.legalBalls > 0 ? ((bowl.runsConceded * 6) / bowl.legalBalls).toFixed(2) : '0.00',
  }));

  const overs = Array.from(oversMap.values())
    .sort((a, b) => a.over - b.over)
    .map((ov) => ({
      ...ov,
      complete: ov.legalBalls >= 6,
      bucket: runsToBucket(ov.runs),
    }));

  const completedOvers = Math.floor(legalBalls / 6);
  const currentOverIndex = Math.min(completedOvers, Math.max(0, maxOvers - 1));
  const currentOverBalls = balls.filter((b) => b.overIndex === completedOvers);

  return {
    battingTeam,
    bowlingTeam,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    completedOvers,
    currentOverNumber: completedOvers + 1, // 1-indexed over currently being bowled (or next if legalBalls % 6 === 0)
    currentOverBalls: currentOverBalls.map((b) => ({
      seq: b.seq,
      label: b.label,
      totalRuns: b.totalRuns,
      isWicket: b.isWicket,
      isLegal: b.isLegal,
      extraType: b.extraType,
    })),
    runRate: calcRunRate(runs, legalBalls),
    extras: { total: extrasTotal, wides, noBalls },
    fours,
    sixes,
    dotBalls,
    batters,
    bowlers,
    oversSummary: overs,
    fallOfWickets,
    lastBall,
    allOut: wickets >= 10,
    inningsComplete: wickets >= 10 || legalBalls >= maxOvers * 6,
    currentOverIndex,
  };
}

function buildScorecard(matchRow, roundBalls) {
  const teamA = JSON.parse(matchRow.team_a_json);
  const teamB = JSON.parse(matchRow.team_b_json);

  const balls1 = roundBalls.filter((b) => b.innings === 1);
  const balls2 = roundBalls.filter((b) => b.innings === 2);

  const innings1 = computeInningsStats(balls1, teamA.code, teamB.code, matchRow.max_overs);
  const innings2 = computeInningsStats(balls2, teamB.code, teamA.code, matchRow.max_overs);

  const currentInningsNum = matchRow.current_innings;
  const active = currentInningsNum === 1 ? innings1 : innings2;
  const target = matchRow.target || (currentInningsNum === 2 ? innings1.runs + 1 : null);

  let runsNeeded = null;
  let ballsRemaining = null;
  let requiredRunRate = null;
  if (currentInningsNum === 2 && target !== null) {
    runsNeeded = Math.max(0, target - innings2.runs);
    ballsRemaining = Math.max(0, matchRow.max_overs * 6 - innings2.legalBalls);
    requiredRunRate =
      runsNeeded === 0
        ? '0.00'
        : ballsRemaining > 0
          ? ((runsNeeded * 6) / ballsRemaining).toFixed(2)
          : '∞';
  }

  const lastSeq = roundBalls.length > 0 ? roundBalls[roundBalls.length - 1].seq : matchRow.next_seq - 1;
  const nextPredictableOver =
    matchRow.status === 'live' && active.completedOvers < matchRow.max_overs
      ? active.completedOvers + 1 // 1-indexed over that hasn't bowled its first ball yet
      : null;

  // Determine if prediction for active.completedOvers + 1 is still open
  const ballsInNextOver = active.oversSummary.find((o) => o.over === active.completedOvers + 1);
  const isPredictionOpen =
    matchRow.status === 'live' &&
    active.completedOvers < matchRow.max_overs &&
    (!ballsInNextOver || ballsInNextOver.balls.length === 0);

  return {
    matchId: matchRow.id,
    title: matchRow.title,
    venue: matchRow.venue,
    format: matchRow.format,
    status: matchRow.status,
    round: matchRow.current_round,
    maxOvers: matchRow.max_overs,
    currentInnings: currentInningsNum,
    target,
    runsNeeded,
    ballsRemaining,
    requiredRunRate,
    tossText: matchRow.toss_text,
    resultText: matchRow.result_text || null,
    simRunning: Boolean(matchRow.sim_running),
    lastSeq,
    teamA: { code: teamA.code, name: teamA.name, color: teamA.color },
    teamB: { code: teamB.code, name: teamB.name, color: teamB.color },
    // Headline flat metrics for fast mobile header rendering & test assertions
    runs: active.runs,
    wickets: active.wickets,
    overs: active.overs,
    legalBalls: active.legalBalls,
    runRate: active.runRate,
    battingTeam: active.battingTeam,
    bowlingTeam: active.bowlingTeam,
    recentBalls: active.currentOverBalls,
    predictionWindow: {
      innings: currentInningsNum,
      over: isPredictionOpen ? nextPredictableOver : active.completedOvers + 2 <= matchRow.max_overs ? active.completedOvers + 2 : null,
      open: matchRow.status === 'live' && (isPredictionOpen || active.completedOvers + 2 <= matchRow.max_overs),
      lockedOver: !isPredictionOpen ? active.completedOvers + 1 : null,
    },
    innings: {
      1: innings1,
      2: innings2,
    },
  };
}

/**
 * Extracts strictly verified match facts to feed the AI Q&A layer.
 * Every number here is derived directly from persisted balls.
 */
function buildGroundedFacts(scorecard, roundBalls) {
  const allBatters = [];
  const allBowlers = [];
  for (const innNum of [1, 2]) {
    const inn = scorecard.innings[innNum];
    for (const b of inn.batters) {
      allBatters.push({ ...b, innings: innNum, team: inn.battingTeam });
    }
    for (const bw of inn.bowlers) {
      allBowlers.push({ ...bw, innings: innNum, team: inn.bowlingTeam });
    }
  }

  const topBatter = [...allBatters].sort((a, b) => b.runs - a.runs || a.balls - b.balls)[0] || null;
  const topBowler =
    [...allBowlers].sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded)[0] || null;

  const activeInn = scorecard.innings[scorecard.currentInnings];
  const lastCompletedOver =
    [...activeInn.oversSummary].reverse().find((o) => o.complete) ||
    activeInn.oversSummary[activeInn.oversSummary.length - 1] ||
    null;

  return {
    matchTitle: scorecard.title,
    venue: scorecard.venue,
    status: scorecard.status,
    tossText: scorecard.tossText,
    resultText: scorecard.resultText,
    totalBallsRecorded: roundBalls.length,
    currentInnings: scorecard.currentInnings,
    battingTeam: scorecard.battingTeam,
    bowlingTeam: scorecard.bowlingTeam,
    currentScore: `${scorecard.runs}/${scorecard.wickets}`,
    currentOvers: scorecard.overs,
    maxOvers: scorecard.maxOvers,
    currentRunRate: scorecard.runRate,
    target: scorecard.target,
    runsNeeded: scorecard.runsNeeded,
    ballsRemaining: scorecard.ballsRemaining,
    requiredRunRate: scorecard.requiredRunRate,
    innings1Summary: {
      team: scorecard.innings[1].battingTeam,
      score: `${scorecard.innings[1].runs}/${scorecard.innings[1].wickets}`,
      overs: scorecard.innings[1].overs,
      runRate: scorecard.innings[1].runRate,
      fours: scorecard.innings[1].fours,
      sixes: scorecard.innings[1].sixes,
      extras: scorecard.innings[1].extras.total,
      dotBalls: scorecard.innings[1].dotBalls,
    },
    innings2Summary: {
      team: scorecard.innings[2].battingTeam,
      score: `${scorecard.innings[2].runs}/${scorecard.innings[2].wickets}`,
      overs: scorecard.innings[2].overs,
      runRate: scorecard.innings[2].runRate,
      fours: scorecard.innings[2].fours,
      sixes: scorecard.innings[2].sixes,
      extras: scorecard.innings[2].extras.total,
      dotBalls: scorecard.innings[2].dotBalls,
    },
    topBatter: topBatter
      ? {
          name: topBatter.name,
          team: topBatter.team,
          runs: topBatter.runs,
          balls: topBatter.balls,
          fours: topBatter.fours,
          sixes: topBatter.sixes,
          strikeRate: topBatter.strikeRate,
          dismissal: topBatter.dismissal,
        }
      : null,
    topBowler: topBowler
      ? {
          name: topBowler.name,
          team: topBowler.team,
          wickets: topBowler.wickets,
          runsConceded: topBowler.runsConceded,
          overs: topBowler.overs,
          economy: topBowler.economy,
        }
      : null,
    currentBatters: activeInn.batters.filter((b) => !b.out).slice(-2),
    lastOver: lastCompletedOver,
    batters: allBatters,
    bowlers: allBowlers,
    fallOfWickets: activeInn.fallOfWickets,
  };
}

module.exports = {
  formatOvers,
  calcRunRate,
  runsToBucket,
  getBucketIndex,
  normalizeBallRow,
  computeInningsStats,
  buildScorecard,
  buildGroundedFacts,
};
