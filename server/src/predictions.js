const { runsToBucket, getBucketIndex } = require('./scorecard');

const VALID_BUCKETS = new Set(['0-5', '6-10', '11+']);

function createPredictionService(db) {
  const insertPred = db.prepare(`
    INSERT INTO predictions (match_id, round, user_id, innings, over_num, bucket)
    VALUES (?, ?, ?, ?, ?, ?)
  `);

  const countOverBalls = db.prepare(`
    SELECT COUNT(*) AS cnt FROM balls
    WHERE match_id = ? AND round = ? AND innings = ? AND over_num = ?
  `);

  const getUserPreds = db.prepare(`
    SELECT id, innings, over_num AS over, bucket, actual_runs AS actualRuns,
           actual_bucket AS actualBucket, points_awarded AS pointsAwarded,
           status, created_at AS createdAt
    FROM predictions
    WHERE match_id = ? AND round = ? AND user_id = ?
    ORDER BY innings ASC, over_num ASC
  `);

  const getPendingForOver = db.prepare(`
    SELECT id, user_id, bucket FROM predictions
    WHERE match_id = ? AND round = ? AND innings = ? AND over_num = ? AND status = 'pending'
  `);

  const updateScored = db.prepare(`
    UPDATE predictions
    SET actual_runs = ?, actual_bucket = ?, points_awarded = ?, status = 'scored'
    WHERE id = ?
  `);

  const getOverRuns = db.prepare(`
    SELECT COALESCE(SUM(total_runs), 0) AS total
    FROM balls
    WHERE match_id = ? AND round = ? AND innings = ? AND over_num = ?
  `);

  const getLeaderboardStmt = db.prepare(`
    SELECT
      u.id AS userId,
      u.name AS name,
      COALESCE(SUM(CASE WHEN p.status = 'scored' THEN p.points_awarded ELSE 0 END), 0) AS points,
      COUNT(CASE WHEN p.status = 'scored' THEN 1 END) AS scoredCount,
      COUNT(CASE WHEN p.points_awarded = 10 THEN 1 END) AS exactHits,
      COUNT(CASE WHEN p.points_awarded = 3 THEN 1 END) AS adjacentHits,
      COUNT(p.id) AS totalPredictions
    FROM predictions p
    JOIN users u ON u.id = p.user_id
    WHERE p.match_id = ?
    GROUP BY u.id, u.name
    ORDER BY points DESC, exactHits DESC, scoredCount DESC, u.name ASC
    LIMIT 50
  `);

  function placePrediction({ matchRow, userId, innings, over, bucket }) {
    const inn = Number(innings);
    const overNum = Number(over); // 1-indexed over per API contract

    if (![1, 2].includes(inn)) {
      return { ok: false, status: 400, error: 'innings must be 1 or 2.' };
    }
    if (!Number.isInteger(overNum) || overNum < 1 || overNum > matchRow.max_overs) {
      return {
        ok: false,
        status: 400,
        error: `over must be an integer between 1 and ${matchRow.max_overs}.`,
      };
    }
    if (!VALID_BUCKETS.has(bucket)) {
      return { ok: false, status: 400, error: 'bucket must be one of: "0-5", "6-10", "11+".' };
    }
    if (matchRow.status === 'completed') {
      return { ok: false, status: 409, error: 'Match has ended; predictions are closed.' };
    }
    if (inn < matchRow.current_innings) {
      return { ok: false, status: 409, error: `Innings ${inn} is already completed and locked.` };
    }

    // Lock check: once the first delivery of (innings, overNum) exists, predictions are locked
    const started = countOverBalls.get(matchRow.id, matchRow.current_round, inn, overNum - 1);
    if (started && started.cnt > 0) {
      return {
        ok: false,
        status: 409,
        error: `Over ${overNum} of innings ${inn} has already started; predictions are locked.`,
      };
    }

    try {
      const info = insertPred.run(matchRow.id, matchRow.current_round, userId, inn, overNum, bucket);
      return {
        ok: true,
        status: 201,
        prediction: {
          id: Number(info.lastInsertRowid),
          matchId: matchRow.id,
          innings: inn,
          over: overNum,
          bucket,
          status: 'pending',
          pointsAwarded: null,
        },
      };
    } catch (err) {
      if (String(err.message).includes('UNIQUE')) {
        return {
          ok: false,
          status: 409,
          error: `You have already predicted innings ${inn}, over ${overNum}.`,
        };
      }
      throw err;
    }
  }

  /**
   * Scores all pending predictions for a completed over (10 for exact bucket, 3 for adjacent).
   */
  function scoreCompletedOver(matchId, round, innings, overIndexZeroBased) {
    const overNumOneBased = overIndexZeroBased + 1;
    const pending = getPendingForOver.all(matchId, round, innings, overNumOneBased);
    if (pending.length === 0) return { scored: 0, actualRuns: 0, actualBucket: null };

    const { total: actualRuns } = getOverRuns.get(matchId, round, innings, overIndexZeroBased);
    const actualBucket = runsToBucket(actualRuns);
    const actualIdx = getBucketIndex(actualBucket);

    let scored = 0;
    for (const p of pending) {
      const predIdx = getBucketIndex(p.bucket);
      const diff = Math.abs(predIdx - actualIdx);
      const points = diff === 0 ? 10 : diff === 1 ? 3 : 0;
      updateScored.run(actualRuns, actualBucket, points, p.id);
      scored += 1;
    }

    return { scored, actualRuns, actualBucket };
  }

  function getUserPredictions(matchId, round, userId) {
    return getUserPreds.all(matchId, round, userId);
  }

  function getLeaderboard(matchId) {
    return getLeaderboardStmt.all(matchId).map((row, idx) => ({
      rank: idx + 1,
      ...row,
    }));
  }

  return {
    placePrediction,
    scoreCompletedOver,
    getUserPredictions,
    getLeaderboard,
    VALID_BUCKETS,
  };
}

module.exports = { createPredictionService, VALID_BUCKETS };
