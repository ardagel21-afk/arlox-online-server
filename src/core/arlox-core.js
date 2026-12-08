'use strict';

const http = require('http');
const { WebSocketServer } = require('ws');
const { resolveConfig } = require('./config');
const { ERROR_CODES, sendPacket, sendError, parseIncomingPacket } = require('./protocol');
const { getClientIpKey, normalizeRoomCode, SecurityGuard } = require('./security');
const { GameModuleRegistry } = require('./game-module-registry');
const { PlayerManager } = require('./player-manager');
const { RoomManager } = require('./room-manager');
const { ConnectionManager } = require('./connection-manager');
const { createHealthHandler } = require('./health-monitor');

function createArloxServer(options = {}) {
  const config = resolveConfig(options);
  const logger = options.logger || console;
  const silentLogger = options.silent ? { log: () => {}, warn: () => {}, error: () => {} } : logger;

  let shuttingDown = false;

  const gameRegistry = new GameModuleRegistry();
  if (Array.isArray(options.games)) {
    for (const mod of options.games) {
      gameRegistry.register(mod);
    }
  }

  const securityGuard = new SecurityGuard(config);
  const playerManager = new PlayerManager();
  const roomManager = new RoomManager({
    config,
    playerManager,
    gameRegistry,
    logger: silentLogger
  });

  const connectionManager = new ConnectionManager({
    config,
    securityGuard,
    onConnectionLost: (ws, reason) => {
      roomManager.handleSocketDisconnected(ws, reason);
    }
  });

  const handleHttpRequest = createHealthHandler({
    roomManager,
    connectionManager,
    gameRegistry,
    isShuttingDown: () => shuttingDown
  });

  const httpServer = http.createServer(handleHttpRequest);
  const wss = new WebSocketServer({
    server: httpServer,
    maxPayload: config.maxWsPayloadBytes
  });

  function routeMessage(ws, ipKey, message) {
    switch (message.type) {
      case 'net:ping': {
        const session = playerManager.getSessionBySocket(ws);
        if (session) {
          const room = roomManager.getRoom(session.roomCode);
          if (room) room.lastActivityAt = Date.now();
        }
        sendPacket(ws, 'net:pong', {
          clientTs: message.payload.ts ?? message.ts ?? null,
          serverTime: Date.now()
        }, { seq: message.seq });
        return;
      }

      case 'net:pong': {
        ws._isAlive = true;
        return;
      }

      case 'room:create': {
        if (!securityGuard.canCreateRoom(ipKey)) {
          sendError(ws, ERROR_CODES.ROOM_CREATE_RATE_LIMITED, 'Too many room creation requests. Please wait.');
          return;
        }
        roomManager.createRoom(ws, ipKey, message.payload);
        return;
      }

      case 'room:join': {
        if (!securityGuard.canJoinRoom(ipKey)) {
          sendError(ws, ERROR_CODES.JOIN_RATE_LIMITED, 'Too many room join attempts. Please wait.');
          return;
        }
        const normalizedCode = normalizeRoomCode(message.payload.roomCode);
        if (!normalizedCode) {
          sendError(ws, ERROR_CODES.INVALID_ROOM_CODE, 'Invalid room code format.');
          return;
        }
        roomManager.joinRoom(ws, ipKey, normalizedCode, message.payload);
        return;
      }

      case 'room:reconnect': {
        if (!securityGuard.canJoinRoom(ipKey)) {
          sendError(ws, ERROR_CODES.JOIN_RATE_LIMITED, 'Too many reconnect attempts. Please wait.');
          return;
        }
        roomManager.reconnectPlayer(ws, ipKey, message.payload);
        return;
      }

      case 'room:leave': {
        roomManager.leaveRoom(ws, 'LEFT_ROOM', true);
        return;
      }

      default: {
        if (message.type.startsWith('game:')) {
          roomManager.handleGameMessage(ws, message);
          return;
        }
        sendError(ws, ERROR_CODES.UNKNOWN_TYPE, `Unsupported message type: ${message.type}`);
      }
    }
  }

  wss.on('connection', (ws, req) => {
    if (shuttingDown) {
      sendError(ws, ERROR_CODES.ROOM_CLOSED, 'Server is shutting down.');
      ws.close(1001, 'Server shutting down');
      return;
    }

    const ipKey = getClientIpKey(req, config.trustProxy);
    if (!securityGuard.canAcceptConnection(ipKey)) {
      sendError(ws, ERROR_CODES.CONNECTION_LIMIT_EXCEEDED, 'Too many concurrent connections from this IP.');
      ws.close(1008, 'Connection limit exceeded');
      return;
    }

    connectionManager.register(ws, ipKey);

    ws.on('message', (data) => {
      ws._isAlive = true;

      const session = playerManager.getSessionBySocket(ws);
      const activeRoom = session ? roomManager.getRoom(session.roomCode) : null;
      const packetLimit = activeRoom && activeRoom.gameModule.maxPacketBytes
        ? activeRoom.gameModule.maxPacketBytes
        : config.maxPacketBytes;
      const msgLimit = activeRoom && activeRoom.gameModule.maxMsgsPerSec
        ? activeRoom.gameModule.maxMsgsPerSec
        : config.maxMsgsPerSec;

      if (securityGuard.isSocketRateLimited(ws, msgLimit)) {
        sendError(ws, ERROR_CODES.RATE_LIMITED, 'Message rate limit exceeded.');
        return;
      }

      const parsed = parseIncomingPacket(data, packetLimit);
      if (!parsed.ok) {
        sendError(ws, parsed.code, parsed.message);
        return;
      }

      routeMessage(ws, ipKey, parsed.message);
    });

    ws.on('close', () => {
      connectionManager.markDisconnected(ws, 'DISCONNECTED');
    });

    ws.on('error', () => {
      connectionManager.markDisconnected(ws, 'SOCKET_ERROR');
    });
  });

  connectionManager.startHeartbeat();

  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    roomManager.cleanupIdleRooms(now);
    securityGuard.prune(now);
  }, config.cleanupIntervalMs);

  if (typeof cleanupTimer.unref === 'function') {
    cleanupTimer.unref();
  }

  function start() {
    return new Promise((resolve, reject) => {
      const onError = (err) => reject(err);
      httpServer.once('error', onError);
      httpServer.listen(config.port, config.host, () => {
        httpServer.removeListener('error', onError);
        resolve(httpServer.address());
      });
    });
  }

  function close() {
    shuttingDown = true;
    clearInterval(cleanupTimer);
    roomManager.closeAllRooms('SERVER_SHUTDOWN');
    connectionManager.closeAll('SERVER_SHUTDOWN');

    return new Promise((resolve) => {
      wss.close(() => {
        httpServer.close(() => resolve());
      });
    });
  }

  return {
    config,
    httpServer,
    wss,
    gameRegistry,
    playerManager,
    roomManager,
    connectionManager,
    securityGuard,
    start,
    close,
    getAddress: () => httpServer.address(),
    registerGame: (mod) => gameRegistry.register(mod)
  };
}

module.exports = {
  createArloxServer
};
