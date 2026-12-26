const path = require('node:path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });
require('dotenv').config();

const config = {
  env: process.env.NODE_ENV || 'development',
  port: Number(process.env.PORT || 3001),
  instanceId: process.env.INSTANCE_ID || `api-${process.pid}`,
  jwtSecret: process.env.JWT_SECRET || 'dev-krikbuzz-secret-change-in-production',
  jwtExpiresInSeconds: Number(process.env.JWT_EXPIRES_IN_SECONDS || 60 * 60 * 24 * 7),
  dbPath: process.env.DB_PATH || path.resolve(__dirname, '../data/krikbuzz.db'),
  redisUrl: process.env.REDIS_URL || '',
  corsOrigin: process.env.CORS_ORIGIN || '*',

  // Ball simulator tuning
  simEnabled: process.env.SIM_ENABLED !== 'false',
  simIntervalMs: Number(process.env.SIM_INTERVAL_MS || 5000), // <= 3s required by spec
  simOversPerInnings: Number(process.env.SIM_OVERS_PER_INNINGS || 6), // Compact exciting chase loop
  simBreakMs: Number(process.env.SIM_BREAK_MS || 8000),

  // Chat rate limiting (M5: 5 messages per 10 seconds)
  chatRateLimitMax: Number(process.env.CHAT_RATE_LIMIT_MAX || 5),
  chatRateLimitWindowMs: Number(process.env.CHAT_RATE_LIMIT_WINDOW_MS || 10_000),

  // AI provider settings (optional; grounded deterministic engine works offline)
  aiProvider: (process.env.AI_PROVIDER || '').toLowerCase(), // gemini | groq | openrouter | openai
  geminiApiKey: process.env.GEMINI_API_KEY || '',
  groqApiKey: process.env.GROQ_API_KEY || '',
  openRouterApiKey: process.env.OPENROUTER_API_KEY || '',
  openAiApiKey: process.env.OPENAI_API_KEY || '',
  aiModel: process.env.AI_MODEL || '',
  aiTimeoutMs: Number(process.env.AI_TIMEOUT_MS || 5000),
};

module.exports = config;
