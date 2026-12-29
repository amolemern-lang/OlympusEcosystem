class RelayStorage {
  constructor(options = {}) {
    this.maxMessages = options.maxMessages || 1000;
    this.maxQueuePerClient = options.maxQueuePerClient || 500;
    this.heartbeatTimeoutMs = options.heartbeatTimeoutMs || 35000;
    this.rateLimitPerSecond = options.rateLimitPerSecond || 100;
    this.latestSequence = 0;
    this.messages = [];
    this.listeners = new Map();
    this.activePolls = new Map();
    this.clients = new Map();
    this.acked = new Map();
    this.seenMessageIds = new Map();
    this.rateWindows = new Map();
  }

  heartbeat(clientId, sender) {
    const now = Date.now();
    const existing = this.clients.get(clientId);
    this.clients.set(clientId, {
      client_id: clientId,
      sender: sender || (existing && existing.sender) || null,
      lastSeen: now
    });
  }

  getActiveClients() {
    const cutoff = Date.now() - this.heartbeatTimeoutMs;
    for (const [clientId, client] of this.clients) {
      if (client.lastSeen < cutoff) this.clients.delete(clientId);
    }
    return [...this.clients.values()].map((client) => ({
      client_id: client.client_id,
      lastSeen: client.lastSeen,
      sender: client.sender
    }));
  }

  getStatus() {
    return {
      latestSequence: this.latestSequence,
      messageCount: this.messages.length,
      activeClientCount: this.getActiveClients().length,
      activePollCount: this.activePolls.size,
      storage: 'in-memory'
    };
  }

  allowSend(clientId) {
    const now = Date.now();
    const window = Math.floor(now / 1000);
    const key = `${clientId}:${window}`;
    const count = (this.rateWindows.get(key) || 0) + 1;
    this.rateWindows.set(key, count);
    if (this.rateWindows.size > 10000) {
      const cutoff = window - 5;
      for (const [rateKey] of this.rateWindows) {
        const rateWindow = Number(rateKey.split(':').at(-1));
        if (rateWindow < cutoff) this.rateWindows.delete(rateKey);
      }
    }
    return count <= this.rateLimitPerSecond;
  }

  add(message) {
    if (this.seenMessageIds.has(message.message_id)) {
      return { duplicate: true, message: this.seenMessageIds.get(message.message_id) };
    }

    const stored = {
      message_id: message.message_id,
      sender: message.sender,
      target: message.target,
      event: message.event,
      payload: message.payload,
      timestamp: Number.isFinite(message.timestamp) ? message.timestamp : Date.now(),
      sequence: ++this.latestSequence
    };

    this.messages.push(stored);
    this.seenMessageIds.set(message.message_id, stored);

    if (this.messages.length > this.maxMessages) {
      this.messages.splice(0, this.messages.length - this.maxMessages);
    }
    if (this.seenMessageIds.size > this.maxMessages * 2) {
      const first = [...this.seenMessageIds.keys()].slice(0, this.seenMessageIds.size - this.maxMessages);
      for (const id of first) this.seenMessageIds.delete(id);
    }

    for (const listeners of this.listeners.values()) {
      for (const listener of listeners) listener(stored);
    }
    return { duplicate: false, message: stored };
  }

  isForClient(message, clientId) {
    if (message.target.type === 'direct') return message.target.client_id === clientId;
    const echoToSender = ['proximity', 'pbc', 'pwarn'].includes(message.event);
    return message.sender.client_id !== clientId || echoToSender;
  }

  pollAfter(after, clientId) {
    const acknowledged = this.acked.get(clientId) || new Set();
    const available = this.messages
      .filter((message) => message.sequence > after)
      .filter((message) => this.isForClient(message, clientId))
      .filter((message) => !acknowledged.has(message.message_id));

    if (available.length > this.maxQueuePerClient) {
      return available.slice(-this.maxQueuePerClient);
    }
    return available;
  }

  acknowledge(clientId, messageIds) {
    let acknowledged = this.acked.get(clientId);
    if (!acknowledged) {
      acknowledged = new Set();
      this.acked.set(clientId, acknowledged);
    }
    for (const id of messageIds) acknowledged.add(id);
    if (acknowledged.size > this.maxMessages) {
      const excess = acknowledged.size - this.maxMessages;
      const iterator = acknowledged.values();
      for (let i = 0; i < excess; i++) acknowledged.delete(iterator.next().value);
    }
  }

  registerPoll(clientId, listener) {
    if (this.activePolls.has(clientId)) return false;
    this.activePolls.set(clientId, listener);
    if (!this.listeners.has(clientId)) this.listeners.set(clientId, new Set());
    this.listeners.get(clientId).add(listener);
    return true;
  }

  unregisterPoll(clientId, listener) {
    this.activePolls.delete(clientId);
    const listeners = this.listeners.get(clientId);
    if (listeners) {
      listeners.delete(listener);
      if (listeners.size === 0) this.listeners.delete(clientId);
    }
  }

  wakeClient(clientId) {
    const listener = this.activePolls.get(clientId);
    if (listener) listener();
  }
}

module.exports = { RelayStorage };
