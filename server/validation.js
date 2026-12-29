const EVENT_RE = /^[A-Za-z0-9._-]{1,64}$/;
const CLIENT_ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function validateSender(sender) {
  if (!isPlainObject(sender)) return 'sender must be an object';
  if (!isNonEmptyString(sender.client_id) || !CLIENT_ID_RE.test(sender.client_id)) {
    return 'sender.client_id must use 1-128 safe characters';
  }
  if (sender.userid !== undefined && !Number.isInteger(sender.userid)) return 'sender.userid must be an integer';
  if (sender.name !== undefined && typeof sender.name !== 'string') return 'sender.name must be a string';
  if (sender.world !== undefined && typeof sender.world !== 'string') return 'sender.world must be a string';
  if (sender.netid !== undefined && !Number.isInteger(sender.netid)) return 'sender.netid must be an integer';
  return null;
}

function validateSend(body) {
  if (!isPlainObject(body)) return 'Request body must be a JSON object';
  if (!isNonEmptyString(body.message_id)) return 'message_id is required';
  if (body.message_id.length > 128) return 'message_id must be at most 128 characters';
  const senderError = validateSender(body.sender);
  if (senderError) return senderError;
  if (!isPlainObject(body.target)) return 'target must be an object';
  if (body.target.type !== 'broadcast' && body.target.type !== 'direct') {
    return 'target.type must be broadcast or direct';
  }
  if (body.target.type === 'direct' && (!isNonEmptyString(body.target.client_id) || !CLIENT_ID_RE.test(body.target.client_id))) {
    return 'target.client_id must use 1-128 safe characters';
  }
  if (typeof body.event !== 'string' || !EVENT_RE.test(body.event)) {
    return 'event must use 1-64 letters, digits, dot, underscore, or hyphen';
  }
  if (!isPlainObject(body.payload)) return 'payload must be a JSON object';
  if (body.timestamp !== undefined && typeof body.timestamp !== 'number') return 'timestamp must be a number';
  return null;
}

function validatePoll(query) {
  if (typeof query.client_id !== 'string' || !CLIENT_ID_RE.test(query.client_id)) {
    return 'client_id is required and must use safe characters';
  }
  if (query.after === undefined || query.after === '') return 'after is required';
  if (!/^\d+$/.test(query.after)) return 'after must be a non-negative integer';
  if (!Number.isSafeInteger(Number(query.after))) return 'after must be a safe integer';
  return null;
}

function validateAck(body) {
  if (!isPlainObject(body)) return 'Request body must be a JSON object';
  if (!isNonEmptyString(body.client_id) || !CLIENT_ID_RE.test(body.client_id)) return 'client_id is required';
  if (!Array.isArray(body.message_ids)) return 'message_ids must be an array';
  if (body.message_ids.length > 1000) return 'message_ids exceeds limit';
  if (!body.message_ids.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 128)) {
    return 'message_ids contains an invalid ID';
  }
  return null;
}

function validateHeartbeat(body) {
  if (!isPlainObject(body)) return 'Request body must be a JSON object';
  if (!isNonEmptyString(body.client_id) || !CLIENT_ID_RE.test(body.client_id)) return 'client_id is required';
  if (body.sender !== undefined) {
    const senderError = validateSender(body.sender);
    if (senderError) return senderError;
  }
  return null;
}

module.exports = { validateSend, validatePoll, validateAck, validateHeartbeat, isPlainObject };
