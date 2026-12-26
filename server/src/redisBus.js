const Redis = require('ioredis');
const config = require('./config');

const CHANNEL_PREFIX = 'krikbuzz:match:';

/**
 * Optional Redis pub/sub bus (Requirement G1) so 2+ backend instances
 * fan out every live ball, commentary patch, chat, and leaderboard update
 * to clients connected on ANY instance.
 *
 * When REDIS_URL is not configured, it transparently operates in local-only mode.
 */
function createRedisBus({ onRemoteMessage }) {
  if (!config.redisUrl) {
    return {
      enabled: false,
      status: 'local-only',
      publish: () => {},
      close: async () => {},
    };
  }

  let status = 'connecting';
  const pub = new Redis(config.redisUrl, {
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    lazyConnect: false,
  });
  const sub = new Redis(config.redisUrl, {
    maxRetriesPerRequest: 2,
    enableReadyCheck: true,
    lazyConnect: false,
  });

  pub.on('ready', () => {
    status = 'connected';
    console.log(`[redis] publisher ready (${config.instanceId})`);
  });
  pub.on('error', (err) => {
    status = 'error';
    console.warn('[redis] pub error:', err.message);
  });
  sub.on('error', (err) => {
    console.warn('[redis] sub error:', err.message);
  });

  sub.psubscribe(`${CHANNEL_PREFIX}*`, (err) => {
    if (err) {
      console.warn('[redis] psubscribe error:', err.message);
    } else {
      console.log(`[redis] subscribed to ${CHANNEL_PREFIX}*`);
    }
  });

  sub.on('pmessage', (_pattern, channel, raw) => {
    try {
      const envelope = JSON.parse(raw);
      // Skip messages originated by this instance (already broadcast locally)
      if (envelope.origin === config.instanceId) return;
      const matchId = channel.slice(CHANNEL_PREFIX.length);
      onRemoteMessage(matchId, envelope.payload);
    } catch (err) {
      console.warn('[redis] malformed message:', err.message);
    }
  });

  return {
    enabled: true,
    get status() {
      return status;
    },
    publish(matchId, payload) {
      const envelope = JSON.stringify({ origin: config.instanceId, payload });
      pub.publish(`${CHANNEL_PREFIX}${matchId}`, envelope).catch(() => {});
    },
    async close() {
      await Promise.allSettled([pub.quit(), sub.quit()]);
    },
  };
}

module.exports = { createRedisBus };
