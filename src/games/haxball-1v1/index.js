'use strict';

const { ERROR_CODES } = require('../../core/protocol');
const {
  GAME_MESSAGE_TYPES,
  SequenceTracker,
  requireHost,
  isPlainObject
} = require('../../core/game-protocol');

function clampAxis(val) {
  return Math.max(-1, Math.min(1, val));
}

/**
 * ARLOX Online — Haxball 1v1 GameModule
 * Host-Authoritative Relay modeliyle calisir; fizik Host istemcide,
 * dogrulama, siralama (seq), snapshot ve reconnect yonetimi sunucudadir.
 */
const haxball1v1Module = {
  gameId: 'haxball-1v1',
  protoVersion: 1,
  mode: 'realtime-relay',
  minPlayers: 2,
  maxPlayers: 2,
  tickRateHz: null,
  maxPacketBytes: 512,
  maxMsgsPerSec: 90,
  reconnectGraceMs: 15000,

  onRoomCreate(roomCtx) {
    roomCtx.state.seqTracker = new SequenceTracker();
    roomCtx.state.lastSnapshot = null;
    roomCtx.state.endedReason = null;
  },

  onPlayerJoin(roomCtx, player) {
    const players = roomCtx.getPlayers();
    if (players.length >= 2 && roomCtx.roomStatus === 'LOBBY') {
      roomCtx.setRoomStatus('IN_GAME');
      roomCtx.state.seqTracker.reset();
      roomCtx.broadcast(GAME_MESSAGE_TYPES.STARTED, {
        gameId: 'haxball-1v1',
        players
      });
    }
  },

  onMessage(roomCtx, player, msg) {
    const { seqTracker } = roomCtx.state;

    switch (msg.type) {
      case GAME_MESSAGE_TYPES.INPUT: {
        if (player.role === 'host') {
          roomCtx.sendError(player.playerId, ERROR_CODES.UNAUTHORIZED_ROLE, 'Only guest may send game:input.');
          return;
        }
        const p = msg.payload;
        if (
          typeof p.ax !== 'number' || !Number.isFinite(p.ax) ||
          typeof p.ay !== 'number' || !Number.isFinite(p.ay) ||
          typeof p.kick !== 'boolean'
        ) {
          roomCtx.sendError(player.playerId, ERROR_CODES.INVALID_MESSAGE, 'ax and ay must be finite numbers and kick must be boolean.');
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

        const host = roomCtx.getPlayers().find((pl) => pl.role === 'host');
        if (!host) return;

        roomCtx.sendTo(host.playerId, GAME_MESSAGE_TYPES.INPUT, {
          fromPlayerId: player.playerId,
          ax: clampAxis(p.ax),
          ay: clampAxis(p.ay),
          kick: p.kick
        }, { seq: msg.seq });
        return;
      }

      case GAME_MESSAGE_TYPES.STATE: {
        const auth = requireHost(roomCtx, player);
        if (!auth.ok) {
          roomCtx.sendError(player.playerId, auth.code, auth.message);
          return;
        }

        const state = msg.payload && msg.payload.state;
        if (!isPlainObject(state)) {
          roomCtx.sendError(player.playerId, ERROR_CODES.INVALID_MESSAGE, 'game:state requires a plain state object.');
          return;
        }

        const effectiveSeq = Number.isInteger(msg.seq) ? msg.seq : (Number.isInteger(state.q) ? state.q : undefined);
        const seqCheck = seqTracker.validateAndAdvance('state:host', effectiveSeq);
        if (!seqCheck.ok) {
          roomCtx.sendError(player.playerId, ERROR_CODES.STALE_MESSAGE, `Out-of-order state (${seqCheck.reason}).`, {
            seq: effectiveSeq,
            lastSeq: seqCheck.lastSeq
          });
          return;
        }

        roomCtx.state.lastSnapshot = state;
        roomCtx.broadcast(GAME_MESSAGE_TYPES.STATE, { state }, player.playerId, { seq: effectiveSeq });
        return;
      }

      case GAME_MESSAGE_TYPES.START: {
        const auth = requireHost(roomCtx, player);
        if (!auth.ok) {
          roomCtx.sendError(player.playerId, auth.code, auth.message);
          return;
        }
        roomCtx.setRoomStatus('IN_GAME');
        roomCtx.state.seqTracker.reset();
        roomCtx.broadcast(GAME_MESSAGE_TYPES.STARTED, { startedBy: player.playerId });
        return;
      }

      case GAME_MESSAGE_TYPES.PAUSE: {
        const auth = requireHost(roomCtx, player);
        if (!auth.ok) {
          roomCtx.sendError(player.playerId, auth.code, auth.message);
          return;
        }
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
        roomCtx.setRoomStatus('IN_GAME');
        roomCtx.broadcast(GAME_MESSAGE_TYPES.RESUMED, { resumedBy: player.playerId });
        return;
      }

      case GAME_MESSAGE_TYPES.END: {
        const auth = requireHost(roomCtx, player);
        if (!auth.ok) {
          roomCtx.sendError(player.playerId, auth.code, auth.message);
          return;
        }
        roomCtx.setRoomStatus('FINISHED');
        roomCtx.state.endedReason = typeof msg.payload.reason === 'string' ? msg.payload.reason : 'MATCH_ENDED';
        roomCtx.broadcast(GAME_MESSAGE_TYPES.ENDED, {
          endedBy: player.playerId,
          reason: roomCtx.state.endedReason,
          summary: isPlainObject(msg.payload.summary) ? msg.payload.summary : null
        });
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
      state: roomCtx.state.lastSnapshot,
      endedReason: roomCtx.state.endedReason,
      players: roomCtx.getPlayers()
    };
  }
};

module.exports = haxball1v1Module;
