const http = require('node:http');
const config = require('./config');
const { createDatabase } = require('./db');
const { createRedisBus } = require('./redisBus');
const { createWsHub } = require('./wsHub');
const { createPredictionService } = require('./predictions');
const { createAiService } = require('./ai');
const { createSimulator } = require('./simulator');
const { createApp } = require('./app');

function startServer(overrides = {}) {
  const db = createDatabase(overrides.dbPath || config.dbPath);
  const predictions = createPredictionService(db);
  const ai = createAiService();

  // Need placeholder reference so redisBus can deliver remote messages to wsHub
  let wsHub = null;
  const redisBus =
    overrides.disableRedis
      ? { enabled: false, status: 'local-only', publish: () => {}, close: async () => {} }
      : createRedisBus({
          onRemoteMessage: (matchId, payload) => {
            if (wsHub) wsHub.broadcastLocal(matchId, payload);
          },
        });

  const server = http.createServer();
  wsHub = createWsHub({ server, db, redisBus });

  const simulator = createSimulator({ db, wsHub, predictions, ai });
  const app = createApp({ db, wsHub, simulator, predictions, ai, redisBus });
  server.on('request', app);

  const port = overrides.port ?? config.port;
  const autoSim = overrides.simEnabled ?? config.simEnabled;

  return new Promise((resolve) => {
    server.listen(port, '0.0.0.0', () => {
      const addr = server.address();
      if (autoSim) {
        simulator.start('demo', overrides.simIntervalMs || config.simIntervalMs);
      }
      resolve({
        server,
        port: addr.port,
        db,
        wsHub,
        simulator,
        predictions,
        ai,
        redisBus,
        async stop() {
          simulator.stopAll();
          wsHub.close();
          await redisBus.close();
          await new Promise((r) => server.close(r));
          db.close();
        },
      });
    });
  });
}

if (require.main === module) {
  startServer().then(({ port, ai, redisBus }) => {
    console.log(`\n🏏 Krikbuzz Live server ready on http://localhost:${port}`);
    console.log(`   WebSocket: ws://localhost:${port}/ws?matchId=demo&since=0`);
    console.log(`   AI mode:   ${ai.provider}`);
    console.log(`   Redis bus: ${redisBus.status}`);
    console.log(`   Seeded login (fan):   fan@krikbuzz.live / fan12345`);
    console.log(`   Seeded login (admin): admin@krikbuzz.live / admin12345\n`);
  });
}

module.exports = { startServer };
