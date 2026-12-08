'use strict';

const crypto = require('crypto');
const { ROOM_CODE_ALPHABET, ROOM_CODE_LENGTH } = require('./config');
const { ERROR_CODES, serializeEnvelope, sendRaw, sendPacket, sendError } = require('./protocol');
const { checkProtocolVersion, GAME_MESSAGE_TYPES } = require('./game-protocol');

function generateRoomCode(existingRooms) {
  const alphabetLen = ROOM_CODE_ALPHABET.length;
  for (let attempt = 0; attempt < 50; attempt++) {
    let code = '';
    for (let i = 0; i < ROOM_CODE_LENGTH; i++) {
      code += ROOM_CODE_ALPHABET[crypto.randomInt(0, alphabetLen)];
    }
    if (!existingRooms.has(code)) {
      return code;
    }
  }
  if (ROOM_CODE_ALPHABET === '0123456789' && ROOM_CODE_LENGTH === 4) {
    const start = crypto.randomInt(0, 10000);
    for (let offset = 0; offset < 10000; offset++) {
      const code = ((start + offset) % 10000).toString().padStart(4, '0');
      if (!existingRooms.has(code)) {
        return code;
      }
    }
  }
  throw new Error('Failed to generate unique room code.');
}

class RoomManager {
  constructor({ config, playerManager, gameRegistry, logger }) {
    this.config = config;
    this.playerManager = playerManager;
    this.gameRegistry = gameRegistry;
    this.logger = logger || console;
    this.rooms = new Map();
  }

  getRoomCount() {
    return this.rooms.size;
  }

  getRoom(roomCode) {
    return this.rooms.get(roomCode) || null;
  }

  createRoomContext(room) {
    const maxBufferedBytes = this.config.maxBufferedBytes;
    return {
      roomCode: room.code,
      gameId: room.gameId,
      state: room.gameState,
      roomStatus: room.status,
      getPlayers: () => Array.from(room.players.values()).map((p) => ({
        playerId: p.playerId,
        role: p.role,
        status: p.status,
        meta: p.meta
      })),
      setRoomStatus: (nextStatus) => {
        room.status = nextStatus;
      },
      sendTo: (playerId, type, payload = {}, options = {}) => {
        const target = room.players.get(playerId);
        if (!target || target.status !== 'connected' || !target.ws) return false;
        return sendPacket(target.ws, type, payload, {
          ...options,
          maxBufferedBytes: options.maxBufferedBytes ?? maxBufferedBytes
        });
      },
      sendError: (playerId, code, message, details) => {
        const target = room.players.get(playerId);
        if (!target || target.status !== 'connected' || !target.ws) return false;
        return sendError(target.ws, code, message, details);
      },
      broadcast: (type, payload = {}, excludePlayerId = null, options = {}) => {
        const limit = options.maxBufferedBytes ?? maxBufferedBytes;
        const serialized = serializeEnvelope(type, payload, options);
        let sent = 0;
        let dropped = 0;
        for (const p of room.players.values()) {
          if (excludePlayerId && p.playerId === excludePlayerId) continue;
          if (p.status === 'connected' && p.ws) {
            if (sendRaw(p.ws, serialized, limit)) {
              sent += 1;
            } else {
              dropped += 1;
            }
          }
        }
        return { sent, dropped };
      },
      closeRoom: (reason = 'MODULE_CLOSED') => {
        this.closeRoom(room.code, reason);
      }
    };
  }

  createRoom(ws, ipKey, payload) {
    const gameId = payload && typeof payload.gameId === 'string' ? payload.gameId.trim() : '';
    const gameModule = this.gameRegistry.get(gameId);
    if (!gameModule) {
      sendError(ws, ERROR_CODES.UNKNOWN_GAME, `Unknown gameId: ${gameId || '(empty)'}`);
      return null;
    }

    const reqProto = payload.protoVersion !== undefined ? payload.protoVersion : gameModule.protoVersion;
    if (!Number.isInteger(reqProto) || reqProto !== gameModule.protoVersion) {
      sendError(ws, ERROR_CODES.VERSION_MISMATCH, 'Game protocol versions do not match.', {
        expected: gameModule.protoVersion,
        received: reqProto
      });
      return null;
    }

    const existingSession = this.playerManager.getSessionBySocket(ws);
    if (existingSession) {
      this.leaveRoom(ws, 'SWITCHED_ROOM');
    }

    const roomCode = generateRoomCode(this.rooms);
    const now = Date.now();
    const maxPlayers = Number.isInteger(payload.maxPlayers) && payload.maxPlayers >= gameModule.minPlayers && payload.maxPlayers <= gameModule.maxPlayers
      ? payload.maxPlayers
      : gameModule.maxPlayers;

    const room = {
      code: roomCode,
      gameId: gameModule.gameId,
      protoVersion: gameModule.protoVersion,
      gameModule,
      status: 'LOBBY',
      maxPlayers,
      players: new Map(),
      nextPlayerNum: 1,
      hostPlayerId: 'p1',
      gameState: {},
      createdAt: now,
      lastActivityAt: now,
      tickTimer: null
    };

    const ctx = this.createRoomContext(room);
    const initRes = this.gameRegistry.invokeHook(gameModule, 'onRoomCreate', ctx, payload);
    if (!initRes.ok) {
      sendError(ws, ERROR_CODES.GAME_MODULE_ERROR, 'Failed to initialize game room.');
      return null;
    }

    const playerId = `p${room.nextPlayerNum++}`;
    const session = this.playerManager.createSession({
      roomCode,
      playerId,
      role: 'host',
      ws,
      ipKey,
      meta: (payload.meta && typeof payload.meta === 'object' && !Array.isArray(payload.meta)) ? payload.meta : {}
    });

    room.players.set(playerId, session);
    this.rooms.set(roomCode, room);

    const joinRes = this.gameRegistry.invokeHook(gameModule, 'onPlayerJoin', ctx, {
      playerId: session.playerId,
      role: session.role,
      meta: session.meta
    });
    if (!joinRes.ok) {
      this.closeRoom(roomCode, 'GAME_MODULE_ERROR');
      sendError(ws, ERROR_CODES.GAME_MODULE_ERROR, 'Game module error during host join.');
      return null;
    }

    this.startRoomTickIfNeeded(room);

    sendPacket(ws, 'room:created', {
      roomCode,
      gameId: room.gameId,
      protoVersion: room.protoVersion,
      playerId: session.playerId,
      role: session.role,
      reconnectToken: session.reconnectToken,
      maxPlayers: room.maxPlayers
    });

    return room;
  }

  joinRoom(ws, ipKey, normalizedCode, payload) {
    const room = this.rooms.get(normalizedCode);
    if (!room) {
      sendError(ws, ERROR_CODES.ROOM_NOT_FOUND, 'Room not found.');
      return null;
    }

    const existingSession = this.playerManager.getSessionBySocket(ws);
    if (existingSession && existingSession.roomCode === normalizedCode) {
      sendError(ws, ERROR_CODES.ALREADY_IN_ROOM, 'Already connected to this room.');
      return null;
    }

    if (payload.gameId !== undefined && payload.gameId !== room.gameId) {
      sendError(ws, ERROR_CODES.UNKNOWN_GAME, 'Room belongs to a different game.');
      return null;
    }

    if (payload.protoVersion !== undefined && payload.protoVersion !== room.protoVersion) {
      sendError(ws, ERROR_CODES.VERSION_MISMATCH, 'Game protocol versions do not match.', {
        expected: room.protoVersion,
        received: payload.protoVersion
      });
      return null;
    }

    if (room.players.size >= room.maxPlayers) {
      sendError(ws, ERROR_CODES.ROOM_FULL, `Room is full (maximum ${room.maxPlayers} players).`);
      return null;
    }

    if (existingSession) {
      this.leaveRoom(ws, 'SWITCHED_ROOM');
    }

    const playerId = `p${room.nextPlayerNum++}`;
    const session = this.playerManager.createSession({
      roomCode: normalizedCode,
      playerId,
      role: 'player',
      ws,
      ipKey,
      meta: (payload.meta && typeof payload.meta === 'object' && !Array.isArray(payload.meta)) ? payload.meta : {}
    });

    room.players.set(playerId, session);
    room.lastActivityAt = Date.now();

    const ctx = this.createRoomContext(room);
    const snapRes = this.gameRegistry.invokeHook(room.gameModule, 'getSnapshot', ctx, {
      playerId: session.playerId,
      role: session.role
    });

    sendPacket(ws, 'room:joined', {
      roomCode: normalizedCode,
      gameId: room.gameId,
      protoVersion: room.protoVersion,
      playerId: session.playerId,
      role: session.role,
      reconnectToken: session.reconnectToken,
      players: ctx.getPlayers(),
      snapshot: snapRes.ok ? (snapRes.result ?? null) : null
    });

    ctx.broadcast('room:peer_joined', {
      roomCode: normalizedCode,
      playerId: session.playerId,
      role: session.role,
      meta: session.meta
    }, session.playerId);

    const joinRes = this.gameRegistry.invokeHook(room.gameModule, 'onPlayerJoin', ctx, {
      playerId: session.playerId,
      role: session.role,
      meta: session.meta
    });

    if (!joinRes.ok) {
      sendError(ws, ERROR_CODES.GAME_MODULE_ERROR, 'Game module error after player join.');
    }

    return session;
  }

  reconnectPlayer(ws, ipKey, payload) {
    const token = typeof payload.reconnectToken === 'string' ? payload.reconnectToken : '';
    const session = this.playerManager.getSessionByToken(token);
    if (!session) {
      sendError(ws, ERROR_CODES.RECONNECT_FAILED, 'Invalid or expired reconnect token.');
      return null;
    }

    const room = this.rooms.get(session.roomCode);
    if (!room) {
      this.playerManager.destroySession(session);
      sendError(ws, ERROR_CODES.ROOM_CLOSED, 'Room no longer exists.');
      return null;
    }

    if (payload.roomCode && payload.roomCode.trim().toUpperCase() !== room.code) {
      sendError(ws, ERROR_CODES.RECONNECT_FAILED, 'Room code mismatch.');
      return null;
    }

    const existingSession = this.playerManager.getSessionBySocket(ws);
    if (existingSession && existingSession !== session) {
      this.leaveRoom(ws, 'SWITCHED_ROOM');
    }

    this.playerManager.attachSocket(session, ws, ipKey);
    room.lastActivityAt = Date.now();

    const ctx = this.createRoomContext(room);
    this.gameRegistry.invokeHook(room.gameModule, 'onPlayerReconnect', ctx, {
      playerId: session.playerId,
      role: session.role
    });

    const snapRes = this.gameRegistry.invokeHook(room.gameModule, 'getSnapshot', ctx, {
      playerId: session.playerId,
      role: session.role
    });

    sendPacket(ws, 'room:reconnected', {
      roomCode: room.code,
      gameId: room.gameId,
      protoVersion: room.protoVersion,
      playerId: session.playerId,
      role: session.role,
      players: ctx.getPlayers(),
      snapshot: snapRes.ok ? (snapRes.result ?? null) : null
    });

    ctx.broadcast('room:peer_reconnected', {
      roomCode: room.code,
      playerId: session.playerId,
      role: session.role
    }, session.playerId);

    return session;
  }

  handleGameMessage(ws, message) {
    const session = this.playerManager.getSessionBySocket(ws);
    if (!session) {
      sendError(ws, ERROR_CODES.NOT_IN_ROOM, 'Join or create a room first.');
      return;
    }

    const room = this.rooms.get(session.roomCode);
    if (!room) {
      sendError(ws, ERROR_CODES.ROOM_NOT_FOUND, 'Room does not exist.');
      return;
    }

    const verCheck = checkProtocolVersion(message, room.protoVersion);
    if (!verCheck.ok) {
      sendError(ws, verCheck.code, verCheck.message);
      return;
    }

    room.lastActivityAt = Date.now();
    const ctx = this.createRoomContext(room);

    if (message.type === GAME_MESSAGE_TYPES.SNAPSHOT_REQUEST && room.gameModule.getSnapshot) {
      const snapRes = this.gameRegistry.invokeHook(room.gameModule, 'getSnapshot', ctx, {
        playerId: session.playerId,
        role: session.role
      });
      if (snapRes.ok) {
        sendPacket(ws, GAME_MESSAGE_TYPES.SNAPSHOT, {
          roomCode: room.code,
          gameId: room.gameId,
          v: room.protoVersion,
          snapshot: snapRes.result ?? null
        });
      } else {
        sendError(ws, ERROR_CODES.GAME_MODULE_ERROR, 'Failed to build game snapshot.');
      }
      return;
    }

    const res = this.gameRegistry.invokeHook(
      room.gameModule,
      'onMessage',
      ctx,
      {
        playerId: session.playerId,
        role: session.role,
        meta: session.meta
      },
      message
    );

    if (!res.ok) {
      this.logger.error(`[arlox-core] GameModule "${room.gameId}" error in room ${room.code}:`, res.error && res.error.message ? res.error.message : res.error);
      sendError(ws, ERROR_CODES.GAME_MODULE_ERROR, 'Game module failed to process message.');
    }
  }

  leaveRoom(ws, reason = 'LEFT_ROOM', notifySelf = false) {
    const session = this.playerManager.getSessionBySocket(ws);
    if (!session) return;

    const room = this.rooms.get(session.roomCode);
    const playerId = session.playerId;
    const role = session.role;
    const roomCode = session.roomCode;

    this.playerManager.destroySession(session);

    if (notifySelf) {
      sendPacket(ws, 'room:left', { roomCode, reason });
    }

    if (!room) return;
    room.players.delete(playerId);

    if (role === 'host' || room.players.size === 0) {
      this.closeRoom(roomCode, reason);
      return;
    }

    room.lastActivityAt = Date.now();
    const ctx = this.createRoomContext(room);
    this.gameRegistry.invokeHook(room.gameModule, 'onPlayerDisconnect', ctx, {
      playerId,
      role
    }, false);

    ctx.broadcast('room:peer_left', {
      roomCode,
      playerId,
      role,
      reason
    });
  }

  handleSocketDisconnected(ws, reason = 'DISCONNECTED') {
    const session = this.playerManager.getSessionBySocket(ws);
    if (!session) return;

    const room = this.rooms.get(session.roomCode);
    if (!room) {
      this.playerManager.destroySession(session);
      return;
    }

    const graceMs = room.gameModule.reconnectGraceMs !== null
      ? room.gameModule.reconnectGraceMs
      : this.config.reconnectGraceMs;

    if (graceMs <= 0) {
      this.leaveRoom(ws, reason, false);
      return;
    }

    const ctx = this.createRoomContext(room);
    this.gameRegistry.invokeHook(room.gameModule, 'onPlayerDisconnect', ctx, {
      playerId: session.playerId,
      role: session.role
    }, true);

    ctx.broadcast('room:peer_reconnecting', {
      roomCode: room.code,
      playerId: session.playerId,
      role: session.role,
      graceMs
    }, session.playerId);

    this.playerManager.markReconnecting(session, graceMs, (expiredSession) => {
      const currentRoom = this.rooms.get(expiredSession.roomCode);
      this.playerManager.destroySession(expiredSession);
      if (!currentRoom) return;

      currentRoom.players.delete(expiredSession.playerId);
      if (expiredSession.role === 'host' || currentRoom.players.size === 0) {
        this.closeRoom(currentRoom.code, 'RECONNECT_TIMEOUT');
        return;
      }

      const currentCtx = this.createRoomContext(currentRoom);
      this.gameRegistry.invokeHook(currentRoom.gameModule, 'onPlayerDisconnect', currentCtx, {
        playerId: expiredSession.playerId,
        role: expiredSession.role
      }, false);

      currentCtx.broadcast('room:peer_left', {
        roomCode: currentRoom.code,
        playerId: expiredSession.playerId,
        role: expiredSession.role,
        reason: 'RECONNECT_TIMEOUT'
      });
    });
  }

  closeRoom(roomCode, reason = 'ROOM_CLOSED') {
    const room = this.rooms.get(roomCode);
    if (!room) return;

    if (room.tickTimer) {
      clearInterval(room.tickTimer);
      room.tickTimer = null;
    }

    const ctx = this.createRoomContext(room);
    this.gameRegistry.invokeHook(room.gameModule, 'onRoomDestroy', ctx, reason);

    for (const session of room.players.values()) {
      if (session.status === 'connected' && session.ws) {
        sendPacket(session.ws, 'room:closed', { roomCode, reason });
      }
      this.playerManager.destroySession(session);
    }

    room.players.clear();
    this.rooms.delete(roomCode);
  }

  startRoomTickIfNeeded(room) {
    const hz = room.gameModule.tickRateHz;
    if (!hz || !room.gameModule.onTick) return;

    const intervalMs = Math.max(10, Math.round(1000 / hz));
    let lastTick = Date.now();

    room.tickTimer = setInterval(() => {
      const now = Date.now();
      const dtMs = now - lastTick;
      lastTick = now;
      const ctx = this.createRoomContext(room);
      const res = this.gameRegistry.invokeHook(room.gameModule, 'onTick', ctx, dtMs);
      if (!res.ok) {
        this.logger.error(`[arlox-core] Tick error in module "${room.gameId}" (room ${room.code}):`, res.error && res.error.message ? res.error.message : res.error);
        this.closeRoom(room.code, 'GAME_MODULE_ERROR');
      }
    }, intervalMs);

    if (typeof room.tickTimer.unref === 'function') {
      room.tickTimer.unref();
    }
  }

  cleanupIdleRooms(now = Date.now()) {
    for (const [code, room] of this.rooms.entries()) {
      const ttl = room.gameModule.idleTtlMs || this.config.roomIdleTtlMs;
      if (now - room.lastActivityAt >= ttl) {
        this.closeRoom(code, 'IDLE_TIMEOUT');
      }
    }
  }

  closeAllRooms(reason = 'SERVER_SHUTDOWN') {
    for (const code of Array.from(this.rooms.keys())) {
      this.closeRoom(code, reason);
    }
  }
}

module.exports = {
  generateRoomCode,
  RoomManager
};
