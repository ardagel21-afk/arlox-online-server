'use strict';

const { WebSocket } = require('ws');

const ERROR_CODES = Object.freeze({
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  RATE_LIMITED: 'RATE_LIMITED',
  JOIN_RATE_LIMITED: 'JOIN_RATE_LIMITED',
  ROOM_CREATE_RATE_LIMITED: 'ROOM_CREATE_RATE_LIMITED',
  INVALID_JSON: 'INVALID_JSON',
  INVALID_MESSAGE: 'INVALID_MESSAGE',
  UNKNOWN_TYPE: 'UNKNOWN_TYPE',
  UNKNOWN_GAME: 'UNKNOWN_GAME',
  VERSION_MISMATCH: 'VERSION_MISMATCH',
  INVALID_ROOM_CODE: 'INVALID_ROOM_CODE',
  ROOM_NOT_FOUND: 'ROOM_NOT_FOUND',
  ROOM_FULL: 'ROOM_FULL',
  ROOM_CLOSED: 'ROOM_CLOSED',
  ALREADY_IN_ROOM: 'ALREADY_IN_ROOM',
  NOT_IN_ROOM: 'NOT_IN_ROOM',
  UNAUTHORIZED_ROLE: 'UNAUTHORIZED_ROLE',
  RECONNECT_FAILED: 'RECONNECT_FAILED',
  GAME_MODULE_ERROR: 'GAME_MODULE_ERROR',
  CONNECTION_LIMIT_EXCEEDED: 'CONNECTION_LIMIT_EXCEEDED',
  STALE_MESSAGE: 'STALE_MESSAGE'
});

function isPlainObject(val) {
  if (!val || typeof val !== 'object' || Array.isArray(val)) return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

const FORBIDDEN_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function hasForbiddenKeys(val, depth = 0) {
  if (depth > 10) return true;
  if (Array.isArray(val)) {
    for (let i = 0; i < val.length; i++) {
      if (hasForbiddenKeys(val[i], depth + 1)) return true;
    }
    return false;
  }
  if (val && typeof val === 'object') {
    for (const key of Object.keys(val)) {
      if (FORBIDDEN_KEYS.has(key)) return true;
      if (hasForbiddenKeys(val[key], depth + 1)) return true;
    }
  }
  return false;
}

function sendRaw(ws, serialized, maxBufferedBytes = 0) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  if (maxBufferedBytes > 0 && ws.bufferedAmount > maxBufferedBytes) {
    return false;
  }
  ws.send(serialized);
  return true;
}

function serializeEnvelope(type, payload = {}, options = {}) {
  const envelope = {
    type,
    payload: isPlainObject(payload) ? payload : {},
    ts: Date.now()
  };
  if (Number.isInteger(options.v)) {
    envelope.v = options.v;
  }
  if (Number.isInteger(options.seq)) {
    envelope.seq = options.seq;
  }
  return JSON.stringify(envelope);
}

function sendPacket(ws, type, payload = {}, options = {}) {
  if (!ws || ws.readyState !== WebSocket.OPEN) return false;
  const serialized = serializeEnvelope(type, payload, options);
  return sendRaw(ws, serialized, options.maxBufferedBytes || 0);
}

function sendError(ws, code, message, details) {
  const payload = { code, message };
  if (details !== undefined) {
    payload.details = details;
  }
  return sendPacket(ws, 'error', payload);
}

function parseIncomingPacket(data, maxPacketBytes) {
  const byteLength = Buffer.isBuffer(data)
    ? data.length
    : Buffer.byteLength(String(data), 'utf8');

  if (byteLength > maxPacketBytes) {
    return {
      ok: false,
      code: ERROR_CODES.PAYLOAD_TOO_LARGE,
      message: `Packet exceeds ${maxPacketBytes} byte limit.`
    };
  }

  let parsed;
  try {
    parsed = JSON.parse(data.toString('utf8'));
  } catch (err) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_JSON,
      message: 'Malformed JSON message.'
    };
  }

  if (!isPlainObject(parsed) || typeof parsed.type !== 'string' || parsed.type.length === 0 || parsed.type.length > 64) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_MESSAGE,
      message: 'Message must be a JSON object with a valid string type.'
    };
  }

  if (hasForbiddenKeys(parsed)) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_MESSAGE,
      message: 'Forbidden property name or excessive nesting in message.'
    };
  }

  const payload = parsed.payload !== undefined ? parsed.payload : {};
  if (!isPlainObject(payload)) {
    return {
      ok: false,
      code: ERROR_CODES.INVALID_MESSAGE,
      message: 'Message payload must be a plain JSON object.'
    };
  }

  return {
    ok: true,
    byteLength,
    message: {
      type: parsed.type,
      payload,
      v: parsed.v !== undefined ? parsed.v : undefined,
      seq: Number.isInteger(parsed.seq) ? parsed.seq : undefined,
      ts: Number.isFinite(parsed.ts) ? parsed.ts : undefined
    }
  };
}

module.exports = {
  ERROR_CODES,
  isPlainObject,
  serializeEnvelope,
  sendRaw,
  sendPacket,
  sendError,
  parseIncomingPacket
};
