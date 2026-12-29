function integerFromEnv(name, fallback, options = {}) {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value)) return fallback;
  if (options.min !== undefined && value < options.min) return fallback;
  if (options.max !== undefined && value > options.max) return fallback;
  return value;
}

module.exports = {
  host: process.env.HOST || '127.0.0.1',
  port: integerFromEnv('PORT', 3000, { min: 1, max: 65535 }),
  apiToken: process.env.API_TOKEN || '',
  pollTimeoutMs: integerFromEnv('POLL_TIMEOUT_MS', 25000, { min: 100, max: 60000 }),
  heartbeatIntervalMs: integerFromEnv('HEARTBEAT_INTERVAL_MS', 10000, { min: 1000, max: 300000 }),
  heartbeatTimeoutMs: integerFromEnv('HEARTBEAT_TIMEOUT_MS', 35000, { min: 5000, max: 600000 }),
  maxMessages: integerFromEnv('MAX_MESSAGES', 1000, { min: 1, max: 100000 }),
  maxQueuePerClient: integerFromEnv('MAX_QUEUE_PER_CLIENT', 500, { min: 1, max: 10000 }),
  rateLimitPerSecond: integerFromEnv('RATE_LIMIT_PER_SECOND', 100, { min: 1, max: 10000 })
};

