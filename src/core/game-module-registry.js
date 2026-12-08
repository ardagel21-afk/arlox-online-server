'use strict';

const VALID_MODES = new Set(['realtime-relay', 'realtime-authoritative', 'turn-based']);

class GameModuleRegistry {
  constructor() {
    this.modules = new Map();
  }

  register(gameModule) {
    if (!gameModule || typeof gameModule !== 'object') {
      throw new Error('GameModule must be an object.');
    }

    const { gameId, protoVersion, mode } = gameModule;
    if (typeof gameId !== 'string' || !/^[a-z0-9][a-z0-9-_]{1,47}$/.test(gameId)) {
      throw new Error(`Invalid gameId: ${String(gameId)}`);
    }
    if (!Number.isInteger(protoVersion) || protoVersion < 1) {
      throw new Error(`Invalid protoVersion for ${gameId}: ${String(protoVersion)}`);
    }
    if (mode !== undefined && !VALID_MODES.has(mode)) {
      throw new Error(`Invalid mode for ${gameId}: ${String(mode)}`);
    }
    if (typeof gameModule.onMessage !== 'function') {
      throw new Error(`GameModule ${gameId} must implement onMessage(roomCtx, player, msg).`);
    }
    if (this.modules.has(gameId)) {
      throw new Error(`GameModule already registered: ${gameId}`);
    }

    const normalized = {
      gameId,
      protoVersion,
      mode: mode || 'turn-based',
      minPlayers: Number.isInteger(gameModule.minPlayers) && gameModule.minPlayers >= 1 ? gameModule.minPlayers : 2,
      maxPlayers: Number.isInteger(gameModule.maxPlayers) && gameModule.maxPlayers >= 1 ? gameModule.maxPlayers : 2,
      tickRateHz: Number.isFinite(gameModule.tickRateHz) && gameModule.tickRateHz > 0 ? gameModule.tickRateHz : null,
      maxPacketBytes: Number.isInteger(gameModule.maxPacketBytes) && gameModule.maxPacketBytes > 0 ? gameModule.maxPacketBytes : null,
      maxMsgsPerSec: Number.isInteger(gameModule.maxMsgsPerSec) && gameModule.maxMsgsPerSec > 0 ? gameModule.maxMsgsPerSec : null,
      reconnectGraceMs: Number.isInteger(gameModule.reconnectGraceMs) && gameModule.reconnectGraceMs >= 0 ? gameModule.reconnectGraceMs : null,
      idleTtlMs: Number.isInteger(gameModule.idleTtlMs) && gameModule.idleTtlMs > 0 ? gameModule.idleTtlMs : null,
      onRoomCreate: typeof gameModule.onRoomCreate === 'function' ? gameModule.onRoomCreate.bind(gameModule) : null,
      onPlayerJoin: typeof gameModule.onPlayerJoin === 'function' ? gameModule.onPlayerJoin.bind(gameModule) : null,
      onMessage: gameModule.onMessage.bind(gameModule),
      onTick: typeof gameModule.onTick === 'function' ? gameModule.onTick.bind(gameModule) : null,
      onPlayerDisconnect: typeof gameModule.onPlayerDisconnect === 'function' ? gameModule.onPlayerDisconnect.bind(gameModule) : null,
      onPlayerReconnect: typeof gameModule.onPlayerReconnect === 'function' ? gameModule.onPlayerReconnect.bind(gameModule) : null,
      getSnapshot: typeof gameModule.getSnapshot === 'function' ? gameModule.getSnapshot.bind(gameModule) : null,
      onRoomDestroy: typeof gameModule.onRoomDestroy === 'function' ? gameModule.onRoomDestroy.bind(gameModule) : null
    };

    if (normalized.minPlayers > normalized.maxPlayers) {
      throw new Error(`GameModule ${gameId}: minPlayers cannot exceed maxPlayers.`);
    }

    this.modules.set(gameId, normalized);
    return normalized;
  }

  get(gameId) {
    return this.modules.get(gameId) || null;
  }

  has(gameId) {
    return this.modules.has(gameId);
  }

  listGameIds() {
    return Array.from(this.modules.keys());
  }

  invokeHook(gameModule, hookName, ...args) {
    const fn = gameModule && gameModule[hookName];
    if (typeof fn !== 'function') {
      return { ok: true, result: undefined };
    }
    try {
      const result = fn(...args);
      return { ok: true, result };
    } catch (err) {
      return { ok: false, error: err };
    }
  }
}

module.exports = {
  VALID_MODES,
  GameModuleRegistry
};
