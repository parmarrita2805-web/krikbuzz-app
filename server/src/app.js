const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const cors = require('cors');
const config = require('./config');
const { hashPassword, verifyPassword, signToken, sanitizeUser, createAuthMiddleware } = require('./auth');
const { normalizeBallRow, buildScorecard, buildGroundedFacts } = require('./scorecard');

function createApp({ db, wsHub, simulator, predictions, ai, redisBus }) {
  const app = express();
  app.use(cors({ origin: config.corsOrigin === '*' ? true : config.corsOrigin.split(',') }));
  app.use(express.json({ limit: '64kb' }));

  const { requireAuth, requireRole, optionalAuth } = createAuthMiddleware(db);

  // Sliding-window in-memory rate limiter for chat (M5: 5 messages per 10 seconds per user)
  const chatTimestamps = new Map();
  function checkChatRateLimit(userId) {
    const now = Date.now();
    const cutoff = now - config.chatRateLimitWindowMs;
    const prev = (chatTimestamps.get(userId) || []).filter((ts) => ts > cutoff);
    if (prev.length >= config.chatRateLimitMax) {
      const retryAfterMs = Math.max(250, prev[0] + config.chatRateLimitWindowMs - now);
      chatTimestamps.set(userId, prev);
      return { allowed: false, retryAfterSeconds: Math.ceil(retryAfterMs / 1000) };
    }
    prev.push(now);
    chatTimestamps.set(userId, prev);
    return { allowed: true };
  }

  // Prepared statements
  const findUserByEmail = db.prepare('SELECT * FROM users WHERE email = ?');
  const insertUser = db.prepare(
    'INSERT INTO users (email, password_hash, name, role) VALUES (?, ?, ?, ?)'
  );
  const listMatchesStmt = db.prepare('SELECT * FROM matches ORDER BY id ASC');
  const getMatchStmt = db.prepare('SELECT * FROM matches WHERE id = ?');
  const getBallsSinceStmt = db.prepare(
    'SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC'
  );
  const getRoundBallsStmt = db.prepare(
    'SELECT * FROM balls WHERE match_id = ? AND round = ? ORDER BY seq ASC'
  );
  const getChatStmt = db.prepare(
    'SELECT id, match_id AS matchId, user_id AS userId, user_name AS userName, user_role AS userRole, text, created_at AS createdAt FROM chat_messages WHERE match_id = ? AND id > ? ORDER BY id ASC LIMIT ?'
  );
  const getRecentChatStmt = db.prepare(
    'SELECT * FROM (SELECT id, match_id AS matchId, user_id AS userId, user_name AS userName, user_role AS userRole, text, created_at AS createdAt FROM chat_messages WHERE match_id = ? ORDER BY id DESC LIMIT ?) ORDER BY id ASC'
  );
  const insertChatStmt = db.prepare(
    'INSERT INTO chat_messages (match_id, user_id, user_name, user_role, text) VALUES (?, ?, ?, ?, ?)'
  );
  const getSummariesStmt = db.prepare(
    'SELECT innings, batting_team AS battingTeam, score_line AS scoreLine, highlights_json AS highlightsJson, source, created_at AS createdAt FROM innings_summaries WHERE match_id = ? AND round = ? ORDER BY innings ASC'
  );

  // --- Health check (required contract) ---
  app.get('/api/health', (_req, res) => {
    const matchCount = listMatchesStmt.all().length;
    res.json({
      status: 'ok',
      instanceId: config.instanceId,
      matches: matchCount,
      wsClients: wsHub.getClientCount(),
      redis: redisBus ? redisBus.status : 'local-only',
      aiProvider: ai.provider,
    });
  });

  // --- Auth (M1) ---
  app.post('/api/auth/signup', (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');
    const name = String(req.body?.name || '').trim();

    if (!email || !email.includes('@')) {
      return res.status(400).json({ error: 'A valid email address is required.' });
    }
    if (password.length < 6) {
      return res.status(400).json({ error: 'Password must be at least 6 characters.' });
    }
    if (name.length < 2) {
      return res.status(400).json({ error: 'Name must be at least 2 characters.' });
    }

    const existing = findUserByEmail.get(email);
    if (existing) {
      return res.status(409).json({ error: 'An account with this email already exists.' });
    }

    // Security: ALWAYS assign 'fan' role server-side (ignore any req.body.role)
    const passwordHash = hashPassword(password);
    const info = insertUser.run(email, passwordHash, name, 'fan');
    const user = sanitizeUser({ id: Number(info.lastInsertRowid), email, name, role: 'fan' });
    const token = signToken({ sub: user.id, role: user.role, email: user.email });
    return res.status(201).json({ token, user });
  });

  app.post('/api/auth/login', (req, res) => {
    const email = String(req.body?.email || '').trim().toLowerCase();
    const password = String(req.body?.password || '');

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required.' });
    }

    const row = findUserByEmail.get(email);
    if (!row || !verifyPassword(password, row.password_hash)) {
      return res.status(401).json({ error: 'Invalid email or password.' });
    }

    const user = sanitizeUser(row);
    const token = signToken({ sub: user.id, role: user.role, email: user.email });
    return res.json({ token, user });
  });

  app.get('/api/auth/me', requireAuth, (req, res) => {
    res.json({ user: req.user });
  });

  // --- Matches & Live Feed (M2) ---
  app.get('/api/matches', (_req, res) => {
    const rows = listMatchesStmt.all();
    const matches = rows.map((m) => {
      const roundBalls = getRoundBallsStmt.all(m.id, m.current_round).map(normalizeBallRow);
      return buildScorecard(m, roundBalls);
    });
    res.json({ matches });
  });

  app.get('/api/matches/:id', (req, res) => {
    const matchRow = getMatchStmt.get(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found.' });
    const roundBalls = getRoundBallsStmt.all(matchRow.id, matchRow.current_round).map(normalizeBallRow);
    const scorecard = buildScorecard(matchRow, roundBalls);
    const summaries = getSummariesStmt
      .all(matchRow.id, matchRow.current_round)
      .map((s) => ({ ...s, highlights: JSON.parse(s.highlightsJson) }));
    res.json({ match: scorecard, scorecard, inningsSummaries: summaries });
  });

  app.get('/api/matches/:id/balls', (req, res) => {
    const matchRow = getMatchStmt.get(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found.' });
    const since = Number(req.query.since ?? 0);
    if (!Number.isFinite(since) || since < 0) {
      return res.status(400).json({ error: 'Query param "since" must be a non-negative integer.' });
    }
    const balls = getBallsSinceStmt.all(matchRow.id, Math.floor(since)).map(normalizeBallRow);
    res.json({ balls });
  });

  // --- Predictions & Leaderboard (M4) ---
  app.get('/api/matches/:id/predictions', optionalAuth, (req, res) => {
    const matchRow = getMatchStmt.get(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found.' });
    const roundBalls = getRoundBallsStmt.all(matchRow.id, matchRow.current_round).map(normalizeBallRow);
    const scorecard = buildScorecard(matchRow, roundBalls);
    const mine = req.user
      ? predictions.getUserPredictions(matchRow.id, matchRow.current_round, req.user.id)
      : [];
    res.json({
      predictions: mine,
      predictionWindow: scorecard.predictionWindow,
    });
  });

  app.post('/api/matches/:id/predictions', requireAuth, (req, res) => {
    const matchRow = getMatchStmt.get(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found.' });

    const { innings, over, bucket } = req.body || {};
    const result = predictions.placePrediction({
      matchRow,
      userId: req.user.id,
      innings,
      over,
      bucket,
    });

    if (!result.ok) {
      return res.status(result.status).json({ error: result.error });
    }
    return res.status(201).json({ prediction: result.prediction });
  });

  app.get('/api/matches/:id/leaderboard', (req, res) => {
    const matchRow = getMatchStmt.get(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found.' });
    res.json({ leaderboard: predictions.getLeaderboard(matchRow.id) });
  });

  // --- Fan Chat with Rate Limit + AI Moderation (M5) ---
  app.get('/api/matches/:id/chat', (req, res) => {
    const matchRow = getMatchStmt.get(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found.' });
    const limit = Math.min(100, Math.max(1, Number(req.query.limit || 50)));
    const since = req.query.since !== undefined ? Number(req.query.since) : null;
    const messages =
      since !== null && Number.isFinite(since)
        ? getChatStmt.all(matchRow.id, Math.floor(since), limit)
        : getRecentChatStmt.all(matchRow.id, limit);
    res.json({ messages });
  });

  app.post('/api/matches/:id/chat', requireAuth, async (req, res) => {
    const matchRow = getMatchStmt.get(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found.' });

    // Rate limit first (5 messages per 10s per user)
    const rl = checkChatRateLimit(req.user.id);
    if (!rl.allowed) {
      res.set('Retry-After', String(rl.retryAfterSeconds));
      return res.status(429).json({
        error: `Slow down! Limit is ${config.chatRateLimitMax} messages per ${config.chatRateLimitWindowMs / 1000} seconds.`,
        retryAfterSeconds: rl.retryAfterSeconds,
      });
    }

    const text = String(req.body?.text || '').trim();
    if (!text) {
      return res.status(400).json({ error: 'Message text is required.' });
    }

    // AI moderation (blocks abuse with HTTP 422)
    const moderation = await ai.moderateChat(text);
    if (!moderation.allowed) {
      return res.status(422).json({
        error: moderation.reason || 'Message blocked by AI moderation.',
        moderationSource: moderation.source,
      });
    }

    const info = insertChatStmt.run(
      matchRow.id,
      req.user.id,
      req.user.name,
      req.user.role,
      text
    );

    const message = {
      id: Number(info.lastInsertRowid),
      matchId: matchRow.id,
      userId: req.user.id,
      userName: req.user.name,
      userRole: req.user.role,
      text,
      createdAt: new Date().toISOString(),
    };

    wsHub.publish(matchRow.id, { type: 'chat', matchId: matchRow.id, message });
    return res.status(201).json({ message });
  });

  // --- Ask the Match (M6b) ---
  app.post('/api/matches/:id/ask', async (req, res) => {
    const matchRow = getMatchStmt.get(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found.' });

    const question = String(req.body?.question || '').trim();
    if (!question) {
      return res.status(400).json({ error: 'Please provide a question.' });
    }

    const roundBalls = getRoundBallsStmt.all(matchRow.id, matchRow.current_round).map(normalizeBallRow);
    const scorecard = buildScorecard(matchRow, roundBalls);
    const facts = buildGroundedFacts(scorecard, roundBalls);
    const result = await ai.answerQuestion(question, facts);

    res.json({
      answer: result.answer,
      refused: result.refused,
      source: result.source,
      asOfSeq: scorecard.lastSeq,
    });
  });

  // --- Admin-only Simulate Control (M1 + Contract) ---
  app.post('/api/matches/:id/simulate', requireRole('admin'), (req, res) => {
    const matchRow = getMatchStmt.get(req.params.id);
    if (!matchRow) return res.status(404).json({ error: 'Match not found.' });

    const action = String(req.body?.action || 'step').toLowerCase();
    const force = req.body?.force;

    if (action === 'start') {
      const interval = Math.max(500, Math.min(10000, Number(req.body?.intervalMs || config.simIntervalMs)));
      simulator.start(matchRow.id, interval);
      return res.json({ status: 'started', intervalMs: interval });
    }
    if (action === 'stop' || action === 'pause') {
      simulator.stop(matchRow.id);
      return res.json({ status: 'stopped' });
    }
    if (action === 'reset') {
      const scorecard = simulator.resetMatch(matchRow.id);
      return res.json({ status: 'reset', scorecard });
    }
    if (action === 'burst') {
      const count = Math.min(12, Math.max(1, Number(req.body?.count || 6)));
      const emitted = [];
      for (let i = 0; i < count; i++) {
        emitted.push(simulator.stepBall(matchRow.id, { force }));
      }
      return res.json({
        status: 'ok',
        count: emitted.length,
        lastBall: emitted[emitted.length - 1]?.ball,
        scorecard: emitted[emitted.length - 1]?.scorecard,
      });
    }

    // Default: emit a single delivery
    const out = simulator.stepBall(matchRow.id, { force });
    return res.json({
      status: 'ok',
      ball: out.ball,
      scorecard: out.scorecard,
      overCompleted: out.overCompleted,
    });
  });

  // Serve built React client in production (single-URL deploy!)
  const clientDist = path.resolve(__dirname, '../../client/dist');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist));
    app.get(/^(?!\/api|\/ws).*/, (_req, res) => {
      res.sendFile(path.join(clientDist, 'index.html'));
    });
  }

  // Error handler
  app.use((err, _req, res, _next) => {
    console.error('[api] unhandled error:', err);
    res.status(500).json({ error: 'Internal server error.' });
  });

  return app;
}

module.exports = { createApp };
