const test = require('node:test');
const assert = require('node:assert/strict');
const WebSocket = require('ws');
const { startServer } = require('../src/index');

let instance;
let baseUrl;
let wsBase;

async function jsonReq(path, { method = 'GET', body, token } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data };
}

test.before(async () => {
  instance = await startServer({
    port: 0,
    dbPath: ':memory:',
    simEnabled: false, // Deterministic step control during contract tests
    disableRedis: true,
  });
  baseUrl = `http://127.0.0.1:${instance.port}`;
  wsBase = `ws://127.0.0.1:${instance.port}`;
});

test.after(async () => {
  await instance.stop();
});

test('GET /api/health returns { status: "ok" }', async () => {
  const { status, data } = await jsonReq('/api/health');
  assert.equal(status, 200);
  assert.equal(data.status, 'ok');
});

test('M1: Signup forces fan role, login works, simulate is admin-only', async () => {
  // Attempt privilege escalation by sending role: "admin"
  const signup = await jsonReq('/api/auth/signup', {
    method: 'POST',
    body: { email: 'testfan@example.com', password: 'password123', name: 'Test Fan', role: 'admin' },
  });
  assert.equal(signup.status, 201);
  assert.ok(signup.data.token);
  assert.equal(signup.data.user.role, 'fan'); // MUST stay fan!

  // Unauthenticated simulate -> 401
  const simNoAuth = await jsonReq('/api/matches/demo/simulate', { method: 'POST' });
  assert.equal(simNoAuth.status, 401);

  // Fan simulate -> 403
  const simFan = await jsonReq('/api/matches/demo/simulate', {
    method: 'POST',
    token: signup.data.token,
  });
  assert.equal(simFan.status, 403);

  // Seeded admin login -> 200 and can simulate
  const adminLogin = await jsonReq('/api/auth/login', {
    method: 'POST',
    body: { email: 'admin@krikbuzz.live', password: 'admin12345' },
  });
  assert.equal(adminLogin.status, 200);
  assert.equal(adminLogin.data.user.role, 'admin');

  const simAdmin = await jsonReq('/api/matches/demo/simulate', {
    method: 'POST',
    token: adminLogin.data.token,
    body: { action: 'step', force: '4' },
  });
  assert.equal(simAdmin.status, 200);
  assert.equal(simAdmin.data.ball.seq, 1);
  assert.equal(simAdmin.data.scorecard.runs, 4);
  assert.equal(simAdmin.data.scorecard.overs, '0.1');
});

test('M4: Predictions lock after over starts, reject duplicates, score 10/3, update leaderboard', async () => {
  const adminToken = (
    await jsonReq('/api/auth/login', {
      method: 'POST',
      body: { email: 'admin@krikbuzz.live', password: 'admin12345' },
    })
  ).data.token;

  const fan1 = (
    await jsonReq('/api/auth/signup', {
      method: 'POST',
      body: { email: 'pred1@example.com', password: 'password123', name: 'Predictor One' },
    })
  ).data;
  const fan2 = (
    await jsonReq('/api/auth/signup', {
      method: 'POST',
      body: { email: 'pred2@example.com', password: 'password123', name: 'Predictor Two' },
    })
  ).data;

  // Over 1 already has seq 1 -> MUST be locked (409)
  const locked = await jsonReq('/api/matches/demo/predictions', {
    method: 'POST',
    token: fan1.token,
    body: { innings: 1, over: 1, bucket: '6-10' },
  });
  assert.equal(locked.status, 409);

  // Over 2 hasn't started yet -> fan1 predicts '11+', fan2 predicts '6-10'
  const p1 = await jsonReq('/api/matches/demo/predictions', {
    method: 'POST',
    token: fan1.token,
    body: { innings: 1, over: 2, bucket: '11+' },
  });
  assert.equal(p1.status, 201);

  const p2 = await jsonReq('/api/matches/demo/predictions', {
    method: 'POST',
    token: fan2.token,
    body: { innings: 1, over: 2, bucket: '6-10' },
  });
  assert.equal(p2.status, 201);

  // Duplicate prediction for same over -> 409
  const dup = await jsonReq('/api/matches/demo/predictions', {
    method: 'POST',
    token: fan1.token,
    body: { innings: 1, over: 2, bucket: '0-5' },
  });
  assert.equal(dup.status, 409);

  // Finish over 1 (5 more legal balls)
  await jsonReq('/api/matches/demo/simulate', {
    method: 'POST',
    token: adminToken,
    body: { action: 'burst', count: 5, force: '1' },
  });

  // Bowl over 2: 6 balls x 2 runs = 12 runs -> bucket '11+'
  await jsonReq('/api/matches/demo/simulate', {
    method: 'POST',
    token: adminToken,
    body: { action: 'burst', count: 6, force: '2' },
  });

  const lb = await jsonReq('/api/matches/demo/leaderboard');
  assert.equal(lb.status, 200);
  const entry1 = lb.data.leaderboard.find((r) => r.userId === fan1.user.id);
  const entry2 = lb.data.leaderboard.find((r) => r.userId === fan2.user.id);
  assert.equal(entry1.points, 10); // Exact hit
  assert.equal(entry2.points, 3);  // Adjacent hit
});

test('M3: Reconnecting WS client receives all missed balls in order + 50-client fan-out < 1s', async () => {
  const adminToken = (
    await jsonReq('/api/auth/login', {
      method: 'POST',
      body: { email: 'admin@krikbuzz.live', password: 'admin12345' },
    })
  ).data.token;

  // Verify HTTP replay endpoint GET /api/matches/demo/balls?since=5
  const httpReplay = await jsonReq('/api/matches/demo/balls?since=5');
  assert.equal(httpReplay.status, 200);
  assert.ok(httpReplay.data.balls.length >= 7);
  assert.equal(httpReplay.data.balls[0].seq, 6);

  // Connect 50 simultaneous WebSocket clients at since=8
  const CLIENT_COUNT = 50;
  const clients = [];
  const replaySeqs = [];

  await Promise.all(
    Array.from({ length: CLIENT_COUNT }, () =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`${wsBase}/ws?matchId=demo&since=8`);
        const gotReplay = [];
        const gotLive = [];
        ws.on('message', (raw) => {
          const msg = JSON.parse(raw.toString());
          if (msg.type === 'ball' && msg.replayed) gotReplay.push(msg.seq);
          if (msg.type === 'ball' && !msg.replayed) gotLive.push({ seq: msg.seq, ts: Date.now() });
          if (msg.type === 'replay_complete') {
            replaySeqs.push(gotReplay);
            resolve();
          }
        });
        ws.on('error', reject);
        clients.push({ ws, gotLive });
      })
    )
  );

  // Every client must have received seq 9, 10, 11, 12 strictly in order
  for (const seqs of replaySeqs) {
    assert.deepEqual(seqs, [9, 10, 11, 12]);
  }

  // Trigger a live ball and assert ALL 50 clients receive it within 1000ms
  const t0 = Date.now();
  const livePromise = Promise.all(
    clients.map(
      (c) =>
        new Promise((resolve, reject) => {
          const timeout = setTimeout(() => reject(new Error('Client timed out > 1s')), 1000);
          c.ws.on('message', (raw) => {
            const msg = JSON.parse(raw.toString());
            if (msg.type === 'ball' && !msg.replayed && msg.seq === 13) {
              clearTimeout(timeout);
              resolve(Date.now() - t0);
            }
          });
        })
    )
  );

  await jsonReq('/api/matches/demo/simulate', {
    method: 'POST',
    token: adminToken,
    body: { action: 'step', force: '6' },
  });

  const latencies = await livePromise;
  const maxLatency = Math.max(...latencies);
  assert.ok(maxLatency < 1000, `Expected max fan-out < 1000ms, got ${maxLatency}ms`);

  for (const c of clients) c.ws.close();
});

test('M5: Fan chat blocks abuse (422) and rate limits > 5 messages / 10s (429)', async () => {
  const chatter = (
    await jsonReq('/api/auth/signup', {
      method: 'POST',
      body: { email: 'chatter@example.com', password: 'password123', name: 'Chatter Fan' },
    })
  ).data;

  // Abusive message -> 422
  const abuse = await jsonReq('/api/matches/demo/chat', {
    method: 'POST',
    token: chatter.token,
    body: { text: 'You are such an idiot loser' },
  });
  assert.equal(abuse.status, 422);

  // Clean messages: 4 allowed (1st failed attempt counted or not: check we hit 429 within 6 clean sends)
  const statuses = [];
  for (let i = 1; i <= 6; i++) {
    const r = await jsonReq('/api/matches/demo/chat', {
      method: 'POST',
      token: chatter.token,
      body: { text: `Go India! Cheer #${i}` },
    });
    statuses.push(r.status);
  }
  assert.ok(statuses.includes(201), 'Valid chat messages should succeed');
  assert.equal(statuses[statuses.length - 1], 429, 'Exceeding 5 msgs/10s must return 429');
});

test('M6b: Ask the match returns grounded stats and refuses unanswerable questions', async () => {
  const top = await jsonReq('/api/matches/demo/ask', {
    method: 'POST',
    body: { question: 'Who is the top scorer?' },
  });
  assert.equal(top.status, 200);
  assert.equal(top.data.refused, false);
  assert.match(top.data.answer, /runs/i);

  const weather = await jsonReq('/api/matches/demo/ask', {
    method: 'POST',
    body: { question: 'What is the weather forecast tomorrow?' },
  });
  assert.equal(weather.status, 200);
  assert.equal(weather.data.refused, true);
});
