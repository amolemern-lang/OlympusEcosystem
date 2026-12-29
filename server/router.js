const express = require('express');
const { LongPollManager } = require('./longPollManager');
const { validateSend, validatePoll, validateAck, validateHeartbeat } = require('./validation');

function formatWIB(timestamp) {
  if (!timestamp) return null;
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return null;

  return date.toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).replace(/\./g, ':') + ' WIB';
}

function createRouter(storage, config) {
  const router = express.Router();
  const pollManager = new LongPollManager(storage, config.pollTimeoutMs);
  const asyncRoute = (handler) => (req, res, next) => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };

  router.get('/status', asyncRoute(async (req, res) => {
    res.json({ ok: true, status: 'running', ...await storage.getStatus(), uptimeSeconds: Math.floor(process.uptime()) });
  }));

  router.get('/clients', asyncRoute(async (req, res) => {
    const activeClients = await storage.getActiveClients();
    const clients = activeClients.map((client) => ({
      ...client,
      lastUpdated: formatWIB(client.lastSeen)
    }));
    res.json({ ok: true, clients });
  }));

  router.post('/send', asyncRoute(async (req, res) => {
    const error = validateSend(req.body);
    if (error) return res.status(400).json({ ok: false, error });

    if (!await storage.allowSend(req.body.sender.client_id)) {
      return res.status(429).json({ ok: false, error: 'Rate limit exceeded' });
    }

    await storage.heartbeat(req.body.sender.client_id, req.body.sender);
    const result = await storage.add(req.body);
    const target = req.body.target.type === 'direct'
      ? req.body.target.client_id
      : 'broadcast';
    console.log(`[Relay] ${result.duplicate ? 'Duplicate' : 'Accepted'} message_id=${req.body.message_id} event=${req.body.event} from=${req.body.sender.client_id} target=${target} sequence=${result.message.sequence}`);
    res.status(result.duplicate ? 200 : 202).json({
      ok: true,
      duplicate: result.duplicate,
      message_id: req.body.message_id,
      sequence: result.message.sequence
    });
  }));

  router.get('/poll', asyncRoute(async (req, res) => {
    const error = validatePoll(req.query);
    if (error) return res.status(400).json({ ok: false, error });

    const after = Number(req.query.after);
    const clientId = req.query.client_id;
    if (typeof storage.waitForMessages === 'function') {
      const controller = new AbortController();
      res.on('close', () => controller.abort());
      const result = await storage.waitForMessages(clientId, after, config.pollTimeoutMs, controller.signal);
      if (!res.writableEnded) {
        res.json({ ok: true, cursor: result.cursor, messages: result.messages });
      }
      return;
    }

    const result = pollManager.wait(clientId, after, res);
    if (!result.ok) {
      return res.status(409).json({ ok: false, error: 'client_id already has an active poll' });
    }

    res.on('close', result.cancel);
  }));

  router.post('/ack', asyncRoute(async (req, res) => {
    const error = validateAck(req.body);
    if (error) return res.status(400).json({ ok: false, error });
    await storage.heartbeat(req.body.client_id);
    await storage.acknowledge(req.body.client_id, req.body.message_ids);
    res.json({ ok: true, acknowledged: req.body.message_ids });
  }));

  router.post('/heartbeat', asyncRoute(async (req, res) => {
    const error = validateHeartbeat(req.body);
    if (error) return res.status(400).json({ ok: false, error });
    await storage.heartbeat(req.body.client_id, req.body.sender);
    console.log(`[Relay] Heartbeat client_id=${req.body.client_id}`);
    res.json({ ok: true, client_id: req.body.client_id, timestamp: Date.now() });
  }));

  return router;
}

module.exports = { createRouter };
