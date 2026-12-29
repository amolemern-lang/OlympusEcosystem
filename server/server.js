const express = require('express');
const config = require('./config');
const { createRouter } = require('./router');
const { RelayStorage } = require('./storage');
const { UpstashRelayStorage } = require('./upstashStorage');

function createApp(options = {}) {
  const runtimeConfig = { ...config, ...options.config };
  const isVercel = process.env.VERCEL === '1';
  if (isVercel) {
    runtimeConfig.pollTimeoutMs = Math.min(runtimeConfig.pollTimeoutMs, 8000);
  }
  const storageOptions = {
    maxMessages: runtimeConfig.maxMessages,
    maxQueuePerClient: runtimeConfig.maxQueuePerClient,
    heartbeatTimeoutMs: runtimeConfig.heartbeatTimeoutMs,
    rateLimitPerSecond: runtimeConfig.rateLimitPerSecond
  };
  let storage = options.storage;
  if (!storage) {
    if (isVercel && process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN) {
      storage = new UpstashRelayStorage({
        url: process.env.UPSTASH_REDIS_REST_URL,
        token: process.env.UPSTASH_REDIS_REST_TOKEN,
        ...storageOptions
      });
    } else {
      if (isVercel) {
        console.warn('WARNING: Upstash credentials are missing; using in-memory storage. State may not be shared across Vercel instances.');
      }
      storage = new RelayStorage(storageOptions);
    }
  }
  const app = express();

  app.disable('x-powered-by');
  app.use('/api', (req, res, next) => {
    const startedAt = Date.now();
    console.log(`[HTTP] -> ${req.method} ${req.originalUrl}`);
    res.on('finish', () => {
      console.log(`[HTTP] <- ${req.method} ${req.originalUrl} status=${res.statusCode} durationMs=${Date.now() - startedAt}`);
    });
    next();
  });
  app.use(express.json({ limit: '16kb' }));

  app.use('/api', (req, res, next) => {
    if (!runtimeConfig.apiToken) return next();
    const authorization = req.get('authorization');
    const expected = `Bearer ${runtimeConfig.apiToken}`;
    if (authorization !== expected) {
      return res.status(401).json({ ok: false, error: 'Unauthorized' });
    }
    next();
  });

  app.use('/api', createRouter(storage, runtimeConfig));

  app.use((err, req, res, next) => {
    if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
      return res.status(400).json({ ok: false, error: 'Malformed JSON body' });
    }
    if (err && (err.type === 'entity.too.large' || err.status === 413)) {
      return res.status(413).json({ ok: false, error: 'Request body exceeds 16 KB limit' });
    }
    console.error('Unhandled request error:', err.message || 'Unknown error');
    res.status(500).json({ ok: false, error: 'Internal server error' });
  });

  return { app, storage, config: runtimeConfig };
}

function start() {
  const { app, config: runtimeConfig } = createApp();
  if (!runtimeConfig.apiToken) {
    console.warn('WARNING: API_TOKEN is empty; API endpoints are unauthenticated.');
  }
  const server = app.listen(runtimeConfig.port, runtimeConfig.host, () => {
    console.log(`Universal Relay listening on http://${runtimeConfig.host}:${runtimeConfig.port}`);
  });
  return server;
}

if (require.main === module) start();

module.exports = { createApp, start };
