const ADD_MESSAGE_SCRIPT = `
local existing = redis.call('GET', KEYS[1])
if existing then
  return cjson.encode({ duplicate = true, message = cjson.decode(existing) })
end
local message = cjson.decode(ARGV[1])
message.sequence = redis.call('INCR', KEYS[2])
local encoded = cjson.encode(message)
redis.call('SET', KEYS[1], encoded, 'EX', ARGV[2])
redis.call('LPUSH', KEYS[3], encoded)
redis.call('LTRIM', KEYS[3], 0, tonumber(ARGV[3]) - 1)
return cjson.encode({ duplicate = false, message = message })
`;

const SEEN_MESSAGE_TTL_SECONDS = 86400;
const ACK_TTL_SECONDS = 86400;
const POLL_INTERVAL_MS = 500;
const KEY_PREFIX = 'relay:{shared}';

class UpstashRelayStorage {
  constructor(options = {}) {
    if (!options.url || !options.token) {
      throw new Error('UPSTASH_REDIS_REST_URL and UPSTASH_REDIS_REST_TOKEN are required on Vercel');
    }

    this.url = options.url.replace(/\/+$/, '');
    this.token = options.token;
    this.maxMessages = options.maxMessages || 1000;
    this.maxQueuePerClient = options.maxQueuePerClient || 500;
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs || 35000;
    this.rateLimitPerSecond = options.rateLimitPerSecond || 100;
  }

  async command(...args) {
    const response = await fetch(this.url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.token}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(args),
      signal: AbortSignal.timeout(3000)
    });

    let body;
    try {
      body = await response.json();
    } catch (error) {
      throw new Error(`Upstash returned invalid JSON: ${error.message}`);
    }

    if (!response.ok || body.error) {
      throw new Error(`Upstash request failed (${response.status}): ${body.error || response.statusText}`);
    }
    return body.result;
  }

  async latestSequence() {
    return Number(await this.command('GET', `${KEY_PREFIX}:sequence`)) || 0;
  }

  async heartbeat(clientId, sender) {
    const existing = sender === undefined ? null : sender;
    const lastSeen = Date.now();
    let clientSender = existing;

    if (clientSender === null) {
      const current = await this.command('HGET', `${KEY_PREFIX}:clients`, clientId);
      if (current) clientSender = JSON.parse(current).sender;
    }

    await this.command(
      'HSET',
      `${KEY_PREFIX}:clients`,
      clientId,
      JSON.stringify({ sender: clientSender, lastSeen })
    );
  }

  async getActiveClients() {
    const entries = await this.command('HGETALL', `${KEY_PREFIX}:clients`);
    const clients = [];
    const expired = [];
    const cutoff = Date.now() - this.heartbeatTimeoutMs;

    if (Array.isArray(entries)) {
      for (let index = 0; index + 1 < entries.length; index += 2) {
        const clientId = entries[index];
        const client = JSON.parse(entries[index + 1]);
        if (client.lastSeen < cutoff) {
          expired.push(clientId);
        } else {
          clients.push({
            client_id: clientId,
            lastSeen: client.lastSeen,
            sender: client.sender
          });
        }
      }
    } else if (entries && typeof entries === 'object') {
      for (const [clientId, value] of Object.entries(entries)) {
        const client = JSON.parse(value);
        if (client.lastSeen < cutoff) {
          expired.push(clientId);
        } else {
          clients.push({
            client_id: clientId,
            lastSeen: client.lastSeen,
            sender: client.sender
          });
        }
      }
    }

    if (expired.length > 0) {
      await this.command('HDEL', `${KEY_PREFIX}:clients`, ...expired);
    }
    return clients;
  }

  async getStatus() {
    const [latestSequence, clients] = await Promise.all([
      this.latestSequence(),
      this.getActiveClients()
    ]);
    return {
      latestSequence,
      messageCount: Number(await this.command('LLEN', `${KEY_PREFIX}:messages`)) || 0,
      activeClientCount: clients.length,
      activePollCount: 0,
      storage: 'upstash-redis'
    };
  }

  async allowSend(clientId) {
    const window = Math.floor(Date.now() / 1000);
    const key = `${KEY_PREFIX}:rate:${clientId}:${window}`;
    const count = Number(await this.command('INCR', key));
    if (count === 1) await this.command('EXPIRE', key, '2');
    return count <= this.rateLimitPerSecond;
  }

  async add(message) {
    const result = await this.command(
      'EVAL',
      ADD_MESSAGE_SCRIPT,
      '3',
      `${KEY_PREFIX}:seen:${message.message_id}`,
      `${KEY_PREFIX}:sequence`,
      `${KEY_PREFIX}:messages`,
      JSON.stringify(message),
      String(SEEN_MESSAGE_TTL_SECONDS),
      String(this.maxMessages)
    );
    return JSON.parse(result);
  }

  isForClient(message, clientId) {
    if (message.target.type === 'direct') return message.target.client_id === clientId;
    const echoToSender = ['proximity', 'pbc', 'pwarn'].includes(message.event);
    return message.sender.client_id !== clientId || echoToSender;
  }

  async pollAfter(after, clientId) {
    const encodedMessages = await this.command('LRANGE', `${KEY_PREFIX}:messages`, '0', String(this.maxMessages - 1));
    const candidates = (encodedMessages || [])
      .map((encoded) => JSON.parse(encoded))
      .filter((message) => message.sequence > after && this.isForClient(message, clientId))
      .sort((left, right) => left.sequence - right.sequence);

    if (candidates.length === 0) return [];

    const acknowledged = await this.command(
      'SMISMEMBER',
      `${KEY_PREFIX}:acked:${clientId}`,
      ...candidates.map((message) => message.message_id)
    );
    const available = candidates.filter((_, index) => !acknowledged[index]);
    if (available.length > this.maxQueuePerClient) {
      return available.slice(-this.maxQueuePerClient);
    }
    return available;
  }

  async acknowledge(clientId, messageIds) {
    if (messageIds.length === 0) return;
    const key = `${KEY_PREFIX}:acked:${clientId}`;
    await this.command('SADD', key, ...messageIds);
    await this.command('EXPIRE', key, String(ACK_TTL_SECONDS));
  }

  async waitForMessages(clientId, after, timeoutMs, signal) {
    const deadline = Date.now() + timeoutMs;
    while (!signal.aborted) {
      const messages = await this.pollAfter(after, clientId);
      if (messages.length > 0) {
        return { cursor: await this.latestSequence(), messages };
      }

      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await new Promise((resolve) => setTimeout(resolve, Math.min(POLL_INTERVAL_MS, remaining)));
    }

    return { cursor: await this.latestSequence(), messages: [] };
  }
}

module.exports = { UpstashRelayStorage };
