'use strict';

const { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } = require('./config');

const ROOM_CODE_REGEX = new RegExp(`^[${ROOM_CODE_ALPHABET}]{${ROOM_CODE_LENGTH}}$`);

function getClientIpKey(req, trustProxy) {
  if (trustProxy && req && req.headers && typeof req.headers['x-forwarded-for'] === 'string') {
    const forwarded = req.headers['x-forwarded-for'].split(',')[0].trim();
    if (forwarded) return forwarded;
  }
  return (req && req.socket && req.socket.remoteAddress) ? req.socket.remoteAddress : 'local';
}

function normalizeRoomCode(rawCode) {
  if (typeof rawCode !== 'string') return null;
  const normalized = rawCode.trim().toUpperCase();
  if (!ROOM_CODE_REGEX.test(normalized)) return null;
  return normalized;
}

class SlidingWindowCounter {
  constructor(windowMs, maxCount) {
    this.windowMs = windowMs;
    this.maxCount = maxCount;
    this.entries = new Map();
  }

  consume(key, now = Date.now()) {
    let entry = this.entries.get(key);
    if (!entry || now - entry.windowStart >= this.windowMs) {
      entry = { windowStart: now, count: 0 };
      this.entries.set(key, entry);
    }
    entry.count += 1;
    return entry.count <= this.maxCount;
  }

  prune(now = Date.now()) {
    for (const [key, entry] of this.entries.entries()) {
      if (now - entry.windowStart >= this.windowMs) {
        this.entries.delete(key);
      }
    }
  }
}

class SecurityGuard {
  constructor(config) {
    this.config = config;
    this.joinLimiter = new SlidingWindowCounter(10000, config.maxJoinAttemptsPer10s);
    this.createRoomLimiter = new SlidingWindowCounter(60000, config.maxRoomsPerIp);
    this.connectionsByIp = new Map();
  }

  canAcceptConnection(ipKey) {
    const current = this.connectionsByIp.get(ipKey) || 0;
    return current < this.config.maxConnectionsPerIp;
  }

  registerConnection(ipKey) {
    const current = this.connectionsByIp.get(ipKey) || 0;
    this.connectionsByIp.set(ipKey, current + 1);
  }

  releaseConnection(ipKey) {
    const current = this.connectionsByIp.get(ipKey) || 0;
    if (current <= 1) {
      this.connectionsByIp.delete(ipKey);
    } else {
      this.connectionsByIp.set(ipKey, current - 1);
    }
  }

  canJoinRoom(ipKey, now = Date.now()) {
    return this.joinLimiter.consume(ipKey, now);
  }

  canCreateRoom(ipKey, now = Date.now()) {
    return this.createRoomLimiter.consume(ipKey, now);
  }

  isSocketRateLimited(ws, limitOverride, now = Date.now()) {
    const limit = Number.isInteger(limitOverride) && limitOverride > 0
      ? limitOverride
      : this.config.maxMsgsPerSec;

    if (!ws._rateWindowStart || now - ws._rateWindowStart >= 1000) {
      ws._rateWindowStart = now;
      ws._rateCount = 0;
    }
    ws._rateCount += 1;
    return ws._rateCount > limit;
  }

  prune(now = Date.now()) {
    this.joinLimiter.prune(now);
    this.createRoomLimiter.prune(now);
  }
}

module.exports = {
  ROOM_CODE_REGEX,
  getClientIpKey,
  normalizeRoomCode,
  SlidingWindowCounter,
  SecurityGuard
};
