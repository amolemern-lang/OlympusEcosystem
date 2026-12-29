class LongPollManager {
  constructor(storage, timeoutMs) {
    this.storage = storage;
    this.timeoutMs = timeoutMs;
  }

  wait(clientId, after, res) {
    let completed = false;
    let timer = null;

    const complete = () => {
      if (completed) return;
      completed = true;
      if (timer) clearTimeout(timer);
      this.storage.unregisterPoll(clientId, complete);
      if (!res.writableEnded) {
        const messages = this.storage.pollAfter(after, clientId);
        if (messages.length > 0) {
          console.log(`[Relay] Poll returning client_id=${clientId} count=${messages.length} message_ids=${messages.map((message) => message.message_id).join(',')}`);
        }
        res.json({
          ok: true,
          cursor: this.storage.latestSequence,
          messages
        });
      }
    };

    if (!this.storage.registerPoll(clientId, complete)) return { ok: false, duplicate: true, cancel: () => {} };

    const available = this.storage.pollAfter(after, clientId);
    if (available.length > 0) {
      complete();
      return { ok: true, cancel: () => {} };
    }

    timer = setTimeout(complete, this.timeoutMs);

    return {
      ok: true,
      cancel: () => {
        if (completed) return;
        completed = true;
        if (timer) clearTimeout(timer);
        this.storage.unregisterPoll(clientId, complete);
      }
    };
  }
}

module.exports = { LongPollManager };
