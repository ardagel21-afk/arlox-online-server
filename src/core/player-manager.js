'use strict';

const crypto = require('crypto');

class PlayerManager {
  constructor() {
    this.sessionsByToken = new Map();
    this.socketToSession = new Map();
  }

  createSession({ roomCode, playerId, role, ws, ipKey, meta = {} }) {
    const reconnectToken = crypto.randomBytes(16).toString('hex');
    const session = {
      playerId,
      roomCode,
      role,
      reconnectToken,
      status: 'connected',
      ws,
      ipKey,
      meta,
      joinedAt: Date.now(),
      disconnectedAt: null,
      graceTimer: null
    };

    this.sessionsByToken.set(reconnectToken, session);
    if (ws) {
      this.socketToSession.set(ws, session);
    }
    return session;
  }

  getSessionBySocket(ws) {
    return this.socketToSession.get(ws) || null;
  }

  getSessionByToken(token) {
    if (typeof token !== 'string' || token.length === 0) return null;
    return this.sessionsByToken.get(token) || null;
  }

  markReconnecting(session, graceMs, onGraceExpired) {
    if (!session) return;
    if (session.ws) {
      this.socketToSession.delete(session.ws);
      session.ws = null;
    }
    session.status = 'reconnecting';
    session.disconnectedAt = Date.now();

    if (session.graceTimer) {
      clearTimeout(session.graceTimer);
      session.graceTimer = null;
    }

    if (graceMs > 0) {
      session.graceTimer = setTimeout(() => {
        session.graceTimer = null;
        if (session.status === 'reconnecting') {
          onGraceExpired(session);
        }
      }, graceMs);
      if (typeof session.graceTimer.unref === 'function') {
        session.graceTimer.unref();
      }
    } else {
      onGraceExpired(session);
    }
  }

  attachSocket(session, newWs, ipKey) {
    if (!session || !newWs) return null;
    if (session.graceTimer) {
      clearTimeout(session.graceTimer);
      session.graceTimer = null;
    }
    if (session.ws && session.ws !== newWs) {
      const oldWs = session.ws;
      this.socketToSession.delete(oldWs);
      try {
        if (oldWs.readyState === 0 || oldWs.readyState === 1) {
          oldWs.close(4001, 'Superseded by reconnect');
        }
      } catch (e) {}
    }
    session.ws = newWs;
    session.ipKey = ipKey || session.ipKey;
    session.status = 'connected';
    session.disconnectedAt = null;
    this.socketToSession.set(newWs, session);
    return session;
  }

  destroySession(session) {
    if (!session) return;
    if (session.graceTimer) {
      clearTimeout(session.graceTimer);
      session.graceTimer = null;
    }
    if (session.ws) {
      this.socketToSession.delete(session.ws);
      session.ws = null;
    }
    session.status = 'disconnected';
    this.sessionsByToken.delete(session.reconnectToken);
  }
}

module.exports = {
  PlayerManager
};
