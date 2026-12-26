const { WebSocketServer, WebSocket } = require('ws');
const { normalizeBallRow, buildScorecard } = require('./scorecard');

/**
 * High-performance WebSocket hub with gap-free catch-up replay.
 *
 * URL: ws://<host>/ws?matchId=<id>&since=<seq>
 *
 * How reconnect replay guarantees zero missed balls and zero duplicates:
 *   1. Register client in `catchingUp` mode with an in-memory buffer.
 *   2. Query persisted balls with `seq > since` ordered ASC.
 *   3. Replay missed balls in order, tracking `lastSentSeq`.
 *   4. Drain buffered live messages arriving during the query (skipping ball seq <= lastSentSeq).
 *   5. Flip `catchingUp = false` for zero-overhead live fan-out.
 */
function createWsHub({ server, db, redisBus }) {
  const wss = new WebSocketServer({ server, path: '/ws' });
  const rooms = new Map(); // matchId -> Set<clientState>

  const getMatch = db.prepare('SELECT * FROM matches WHERE id = ?');
  const getBallsSince = db.prepare(
    'SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC'
  );
  const getRoundBalls = db.prepare(
    'SELECT * FROM balls WHERE match_id = ? AND round = ? ORDER BY seq ASC'
  );
  const getLatestSeq = db.prepare(
    'SELECT COALESCE(MAX(seq), 0) AS maxSeq FROM balls WHERE match_id = ?'
  );

  function addClient(matchId, client) {
    if (!rooms.has(matchId)) rooms.set(matchId, new Set());
    rooms.get(matchId).add(client);
  }

  function removeClient(matchId, client) {
    const room = rooms.get(matchId);
    if (!room) return;
    room.delete(client);
    if (room.size === 0) rooms.delete(matchId);
  }

  function sendJson(ws, payloadStr) {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(payloadStr);
    }
  }

  function broadcastLocal(matchId, message) {
    const room = rooms.get(matchId);
    if (!room || room.size === 0) return;

    // Serialize once for all connected clients (big win at scale!)
    const serialized = JSON.stringify(message);
    for (const client of room) {
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      if (client.catchingUp) {
        client.buffer.push(message);
      } else {
        // Guard against slow clients causing runaway memory growth
        if (client.ws.bufferedAmount > 1_000_000) {
          client.ws.terminate();
          continue;
        }
        client.ws.send(serialized);
      }
    }
  }

  function publish(matchId, message) {
    broadcastLocal(matchId, message);
    if (redisBus && redisBus.enabled) {
      redisBus.publish(matchId, message);
    }
  }

  wss.on('connection', (ws, req) => {
    const url = new URL(req.url || '/ws', 'http://localhost');
    const matchId = url.searchParams.get('matchId') || 'demo';
    const sinceParam = url.searchParams.get('since');
    const hasSince = sinceParam !== null && sinceParam !== '';
    const parsedSince = hasSince ? Number(sinceParam) : null;

    const matchRow = getMatch.get(matchId);
    if (!matchRow) {
      ws.send(JSON.stringify({ type: 'error', error: `Match '${matchId}' not found` }));
      ws.close(1008, 'Match not found');
      return;
    }

    const client = {
      ws,
      matchId,
      isAlive: true,
      catchingUp: true,
      buffer: [],
      lastSentSeq: Number.isFinite(parsedSince) && parsedSince >= 0 ? Math.floor(parsedSince) : null,
    };

    // Step 1: Register before reading DB so nothing slips through the gap
    addClient(matchId, client);

    ws.on('pong', () => {
      client.isAlive = true;
    });

    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(raw.toString());
        if (msg.type === 'ping') {
          sendJson(ws, JSON.stringify({ type: 'pong', ts: Date.now() }));
        }
      } catch {
        // Ignore malformed client frames
      }
    });

    ws.on('close', () => removeClient(matchId, client));
    ws.on('error', () => removeClient(matchId, client));

    // Step 2: Send initial hello + current scorecard snapshot
    const roundBalls = getRoundBalls.all(matchId, matchRow.current_round).map(normalizeBallRow);
    const scorecard = buildScorecard(matchRow, roundBalls);
    const latestSeqRow = getLatestSeq.get(matchId);
    sendJson(
      ws,
      JSON.stringify({
        type: 'hello',
        matchId,
        latestSeq: latestSeqRow.maxSeq,
        scorecard,
        serverTime: Date.now(),
      })
    );

    // Step 3: Replay every missed ball in strict ascending seq order
    if (client.lastSentSeq !== null) {
      const missed = getBallsSince.all(matchId, client.lastSentSeq).map(normalizeBallRow);
      for (const ball of missed) {
        sendJson(
          ws,
          JSON.stringify({
            type: 'ball',
            matchId,
            seq: ball.seq,
            replayed: true,
            ball,
          })
        );
        if (ball.seq > client.lastSentSeq) {
          client.lastSentSeq = ball.seq;
        }
      }
      sendJson(
        ws,
        JSON.stringify({
          type: 'replay_complete',
          matchId,
          replayedCount: missed.length,
          lastSeq: client.lastSentSeq,
        })
      );
    } else {
      client.lastSentSeq = latestSeqRow.maxSeq;
    }

    // Step 4: Drain buffered live messages strictly after lastSentSeq
    while (client.buffer.length > 0) {
      const queued = client.buffer.shift();
      if (queued.type === 'ball') {
        if (queued.seq <= client.lastSentSeq) continue;
        client.lastSentSeq = queued.seq;
      }
      sendJson(ws, JSON.stringify(queued));
    }

    // Step 5: Switch to live streaming mode
    client.catchingUp = false;
  });

  // Heartbeat to prune half-open connections cleanly
  const heartbeat = setInterval(() => {
    for (const room of rooms.values()) {
      for (const client of room) {
        if (!client.isAlive) {
          client.ws.terminate();
          continue;
        }
        client.isAlive = false;
        client.ws.ping();
      }
    }
  }, 30_000);
  heartbeat.unref?.();

  function getClientCount(matchId) {
    if (matchId) return rooms.get(matchId)?.size || 0;
    let total = 0;
    for (const room of rooms.values()) total += room.size;
    return total;
  }

  function close() {
    clearInterval(heartbeat);
    wss.close();
  }

  return {
    publish,
    broadcastLocal,
    getClientCount,
    close,
  };
}

module.exports = { createWsHub };
