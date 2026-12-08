'use strict';

const { WebSocket } = require('ws');
const { sendPacket } = require('./protocol');

class ConnectionManager {
  constructor({ config, securityGuard, onConnectionLost }) {
    this.config = config;
    this.securityGuard = securityGuard;
    this.onConnectionLost = onConnectionLost;
    this.clients = new Set();
    this.heartbeatTimer = null;
  }

  getActiveCount() {
    return this.clients.size;
  }

  register(ws, ipKey) {
    ws._ipKey = ipKey;
    ws._isAlive = true;
    ws._closedHandled = false;
    this.clients.add(ws);
    this.securityGuard.registerConnection(ipKey);

    ws.on('pong', () => {
      ws._isAlive = true;
    });
  }

  markDisconnected(ws, reason = 'DISCONNECTED') {
    if (ws._closedHandled) return;
    ws._closedHandled = true;
    if (this.clients.has(ws)) {
      this.clients.delete(ws);
      this.securityGuard.releaseConnection(ws._ipKey);
    }
    if (typeof this.onConnectionLost === 'function') {
      this.onConnectionLost(ws, reason);
    }
  }

  startHeartbeat() {
    if (this.heartbeatTimer || !this.config.heartbeatIntervalMs) return;

    this.heartbeatTimer = setInterval(() => {
      for (const ws of this.clients) {
        if (ws._isAlive === false) {
          this.markDisconnected(ws, 'HEARTBEAT_TIMEOUT');
          try {
            ws.terminate();
          } catch (e) {}
          continue;
        }
        ws._isAlive = false;
        if (ws.readyState === WebSocket.OPEN) {
          try {
            ws.ping();
          } catch (e) {}
        }
      }
    }, this.config.heartbeatIntervalMs);

    if (typeof this.heartbeatTimer.unref === 'function') {
      this.heartbeatTimer.unref();
    }
  }

  stopHeartbeat() {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
  }

  closeAll(reason = 'SERVER_SHUTDOWN') {
    this.stopHeartbeat();
    for (const ws of Array.from(this.clients)) {
      if (ws.readyState === WebSocket.OPEN) {
        sendPacket(ws, 'system:server_restarting', { reason, retryAfterMs: 5000 });
      }
      try {
        ws.terminate();
      } catch (e) {}
    }
    this.clients.clear();
  }
}

module.exports = {
  ConnectionManager
};
