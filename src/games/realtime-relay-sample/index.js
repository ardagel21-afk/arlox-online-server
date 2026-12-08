'use strict';

const { ERROR_CODES } = require('../../core/protocol');
const {
  GAME_MESSAGE_TYPES,
  SequenceTracker,
  requireHost,
  requireRoomStatus,
  isPlainObject,
  isIntervalElapsed
} = require('../../core/game-protocol');

/**
 * Genel amacli gercek zamanli Host-Authoritative Relay ornek oyun modulu.
 * Herhangi bir gercek zamanli oyun icin standart P3 protokol akisini gosterir.
 */
const realtimeRelaySampleModule = {
  gameId: 'realtime-relay-sample',
  protoVersion: 1,
  mode: 'realtime-relay',
  minPlayers: 2,
  maxPlayers: 4,
  tickRateHz: null,
  maxPacketBytes: 1024,
  maxMsgsPerSec: 90,
  minInputIntervalMs: 12,
  minStateIntervalMs: 25,

  onRoomCreate(roomCtx) {
    roomCtx.state.seqTracker = new SequenceTracker();
    roomCtx.state.lastState = null;
    roomCtx.state.lastStateAt = 0;
    roomCtx.state.lastInputAtByPlayer = new Map();
    roomCtx.state.lastInputHashByPlayer = new Map();
    roomCtx.state.endedReason = null;
  },

  onMessage(roomCtx, player, msg) {
    const { seqTracker } = roomCtx.state;

    switch (msg.type) {
      case GAME_MESSAGE_TYPES.START: {
        const auth = requireHost(roomCtx, player);
        if (!auth.ok) {
          roomCtx.sendError(player.playerId, auth.code, auth.message);
          return;
        }
        const statusCheck = requireRoomStatus(roomCtx, ['LOBBY', 'FINISHED']);
        if (!statusCheck.ok) {
          roomCtx.sendTo(player.playerId, GAME_MESSAGE_TYPES.REJECTED, { reason: statusCheck.reason });
          return;
        }
        roomCtx.setRoomStatus('IN_GAME');
        roomCtx.state.lastState = null;
        roomCtx.state.endedReason = null;
        seqTracker.reset();
        roomCtx.broadcast(GAME_MESSAGE_TYPES.STARTED, {
          startedBy: player.playerId,
          players: roomCtx.getPlayers()
        });
        return;
      }

      case GAME_MESSAGE_TYPES.PAUSE: {
        const auth = requireHost(roomCtx, player);
        if (!auth.ok) {
          roomCtx.sendError(player.playerId, auth.code, auth.message);
          return;
        }
        if (roomCtx.roomStatus !== 'IN_GAME') return;
        roomCtx.setRoomStatus('PAUSED');
        roomCtx.broadcast(GAME_MESSAGE_TYPES.PAUSED, {
          pausedBy: player.playerId,
          reason: typeof msg.payload.reason === 'string' ? msg.payload.reason : 'HOST_PAUSED'
        });
        return;
      }

      case GAME_MESSAGE_TYPES.RESUME: {
        const auth = requireHost(roomCtx, player);
        if (!auth.ok) {
          roomCtx.sendError(player.playerId, auth.code, auth.message);
          return;
        }
        if (roomCtx.roomStatus !== 'PAUSED') return;
        roomCtx.setRoomStatus('IN_GAME');
        roomCtx.broadcast(GAME_MESSAGE_TYPES.RESUMED, {
          resumedBy: player.playerId
        });
        return;
      }

      case GAME_MESSAGE_TYPES.END: {
        const auth = requireHost(roomCtx, player);
        if (!auth.ok) {
          roomCtx.sendError(player.playerId, auth.code, auth.message);
          return;
        }
        roomCtx.setRoomStatus('FINISHED');
        roomCtx.state.endedReason = typeof msg.payload.reason === 'string' ? msg.payload.reason : 'HOST_ENDED';
        roomCtx.broadcast(GAME_MESSAGE_TYPES.ENDED, {
          endedBy: player.playerId,
          reason: roomCtx.state.endedReason,
          summary: isPlainObject(msg.payload.summary) ? msg.payload.summary : null
        });
        return;
      }

      case GAME_MESSAGE_TYPES.INPUT: {
        if (player.role === 'host') {
          roomCtx.sendError(player.playerId, ERROR_CODES.UNAUTHORIZED_ROLE, 'Host processes local input directly.');
          return;
        }
        if (roomCtx.roomStatus !== 'IN_GAME') {
          roomCtx.sendTo(player.playerId, GAME_MESSAGE_TYPES.REJECTED, { reason: 'GAME_NOT_ACTIVE' });
          return;
        }
        if (!isPlainObject(msg.payload)) {
          roomCtx.sendError(player.playerId, ERROR_CODES.INVALID_MESSAGE, 'Input payload must be an object.');
          return;
        }

        const seqCheck = seqTracker.validateAndAdvance(`in:${player.playerId}`, msg.seq);
        if (!seqCheck.ok) {
          roomCtx.sendError(player.playerId, ERROR_CODES.STALE_MESSAGE, `Out-of-order input (${seqCheck.reason}).`, {
            seq: msg.seq,
            lastSeq: seqCheck.lastSeq
          });
          return;
        }

        const now = Date.now();
        const lastAt = roomCtx.state.lastInputAtByPlayer.get(player.playerId) || 0;
        const inputHash = JSON.stringify(msg.payload);
        const prevHash = roomCtx.state.lastInputHashByPlayer.get(player.playerId);
        if (inputHash === prevHash && !isIntervalElapsed(lastAt, this.minInputIntervalMs, now)) {
          return;
        }

        roomCtx.state.lastInputAtByPlayer.set(player.playerId, now);
        roomCtx.state.lastInputHashByPlayer.set(player.playerId, inputHash);

        const hostPlayer = roomCtx.getPlayers().find((p) => p.role === 'host');
        if (hostPlayer) {
          roomCtx.sendTo(hostPlayer.playerId, GAME_MESSAGE_TYPES.INPUT, {
            fromPlayerId: player.playerId,
            input: msg.payload
          }, { seq: msg.seq });
        }
        return;
      }

      case GAME_MESSAGE_TYPES.STATE: {
        const auth = requireHost(roomCtx, player);
        if (!auth.ok) {
          roomCtx.sendError(player.playerId, auth.code, auth.message);
          return;
        }
        if (!isPlainObject(msg.payload.state)) {
          roomCtx.sendError(player.playerId, ERROR_CODES.INVALID_MESSAGE, 'game:state requires a plain state object.');
          return;
        }

        const seqCheck = seqTracker.validateAndAdvance('state:host', msg.seq);
        if (!seqCheck.ok) {
          roomCtx.sendError(player.playerId, ERROR_CODES.STALE_MESSAGE, `Out-of-order state (${seqCheck.reason}).`, {
            seq: msg.seq,
            lastSeq: seqCheck.lastSeq
          });
          return;
        }

        const now = Date.now();
        if (!isIntervalElapsed(roomCtx.state.lastStateAt, this.minStateIntervalMs, now)) {
          return;
        }
        roomCtx.state.lastStateAt = now;
        roomCtx.state.lastState = msg.payload.state;

        roomCtx.broadcast(GAME_MESSAGE_TYPES.STATE, {
          state: msg.payload.state
        }, player.playerId, { seq: msg.seq });
        return;
      }

      default:
        roomCtx.sendTo(player.playerId, GAME_MESSAGE_TYPES.REJECTED, {
          reason: 'UNSUPPORTED_ACTION',
          action: msg.type
        });
    }
  },

  onPlayerDisconnect(roomCtx, player, isTemporary) {
    if (isTemporary && roomCtx.roomStatus === 'IN_GAME') {
      roomCtx.setRoomStatus('PAUSED');
      roomCtx.broadcast(GAME_MESSAGE_TYPES.PAUSED, {
        reason: 'PEER_RECONNECTING',
        playerId: player.playerId
      }, player.playerId);
    }
  },

  onPlayerReconnect(roomCtx, player) {
    if (roomCtx.roomStatus === 'PAUSED') {
      roomCtx.setRoomStatus('IN_GAME');
      roomCtx.broadcast(GAME_MESSAGE_TYPES.RESUMED, {
        reason: 'PEER_RECONNECTED',
        playerId: player.playerId
      }, player.playerId);
    }
  },

  getSnapshot(roomCtx) {
    return {
      roomStatus: roomCtx.roomStatus,
      lastState: roomCtx.state.lastState,
      endedReason: roomCtx.state.endedReason,
      players: roomCtx.getPlayers()
    };
  }
};

module.exports = realtimeRelaySampleModule;
