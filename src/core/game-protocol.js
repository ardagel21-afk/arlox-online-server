'use strict';

const { ERROR_CODES, isPlainObject } = require('./protocol');

const GAME_MESSAGE_TYPES = Object.freeze({
  START: 'game:start',
  STARTED: 'game:started',
  PAUSE: 'game:pause',
  PAUSED: 'game:paused',
  RESUME: 'game:resume',
  RESUMED: 'game:resumed',
  END: 'game:end',
  ENDED: 'game:ended',
  INPUT: 'game:input',
  STATE: 'game:state',
  EVENT: 'game:event',
  ACTION: 'game:action',
  MOVE: 'game:move',
  ACTION_APPLIED: 'game:action_applied',
  REJECTED: 'game:rejected',
  SNAPSHOT: 'game:snapshot',
  SNAPSHOT_REQUEST: 'game:snapshot_request'
});

/**
 * Oyuncu veya kanal bazli artan sira numarasi (seq) takibi.
 * Eski veya tekrar eden mesajlari tespit etmek icin kullanilir.
 */
class SequenceTracker {
  constructor() {
    this.lastSeqByKey = new Map();
  }

  /**
   * @returns {{ ok: boolean, reason?: string, seq?: number, lastSeq?: number }}
   */
  validateAndAdvance(key, seq, options = {}) {
    const required = Boolean(options.required);
    if (seq === undefined || seq === null) {
      return required
        ? { ok: false, reason: 'MISSING_SEQ' }
        : { ok: true };
    }

    if (!Number.isInteger(seq) || seq < 0) {
      return { ok: false, reason: 'INVALID_SEQ' };
    }

    const lastSeq = this.lastSeqByKey.get(key);
    if (lastSeq !== undefined && seq <= lastSeq) {
      return { ok: false, reason: 'STALE_SEQ', seq, lastSeq };
    }

    this.lastSeqByKey.set(key, seq);
    return { ok: true, seq };
  }

  getLastSeq(key) {
    return this.lastSeqByKey.get(key) ?? null;
  }

  reset(key) {
    if (key === undefined) {
      this.lastSeqByKey.clear();
    } else {
      this.lastSeqByKey.delete(key);
    }
  }
}

function checkProtocolVersion(msg, expectedVersion) {
  if (msg.v === undefined || msg.v === null) {
    return { ok: true };
  }
  if (!Number.isInteger(msg.v) || msg.v !== expectedVersion) {
    return {
      ok: false,
      code: ERROR_CODES.VERSION_MISMATCH,
      message: `Game message protocol version mismatch (expected ${expectedVersion}, got ${msg.v}).`
    };
  }
  return { ok: true };
}

function requireHost(roomCtx, player) {
  if (!player || player.role !== 'host') {
    return {
      ok: false,
      code: ERROR_CODES.UNAUTHORIZED_ROLE,
      message: 'Only room host can perform this action.'
    };
  }
  return { ok: true };
}

function requireRoomStatus(roomCtx, allowedStatuses) {
  if (!allowedStatuses.includes(roomCtx.roomStatus)) {
    return {
      ok: false,
      reason: 'INVALID_ROOM_STATUS',
      currentStatus: roomCtx.roomStatus
    };
  }
  return { ok: true };
}

function validateNumberField(val, min, max) {
  return typeof val === 'number' && Number.isFinite(val) && val >= min && val <= max;
}

function validateStringField(val, minLen = 1, maxLen = 64) {
  return typeof val === 'string' && val.length >= minLen && val.length <= maxLen;
}

function isIntervalElapsed(lastAtMs, minIntervalMs, nowMs = Date.now()) {
  if (!minIntervalMs || minIntervalMs <= 0) return true;
  if (!lastAtMs) return true;
  return (nowMs - lastAtMs) >= minIntervalMs;
}

module.exports = {
  GAME_MESSAGE_TYPES,
  SequenceTracker,
  checkProtocolVersion,
  requireHost,
  requireRoomStatus,
  validateNumberField,
  validateStringField,
  isIntervalElapsed,
  isPlainObject
};
