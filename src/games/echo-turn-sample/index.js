'use strict';

const { ERROR_CODES } = require('../../core/protocol');
const { GAME_MESSAGE_TYPES, SequenceTracker } = require('../../core/game-protocol');

/**
 * Örnek test GameModule: Sıra tabanlı basit sayı/hamle doğrulamalı oyun şablonu.
 * Çekirdeğin oyun bağımsız modül kontratını göstermek ve test etmek için kullanılır.
 */
const echoTurnSampleModule = {
  gameId: 'echo-turn-sample',
  protoVersion: 1,
  mode: 'turn-based',
  minPlayers: 2,
  maxPlayers: 2,
  tickRateHz: null,
  maxPacketBytes: 1024,
  maxMsgsPerSec: 30,

  onRoomCreate(roomCtx) {
    roomCtx.state.turnOrder = [];
    roomCtx.state.turnIndex = 0;
    roomCtx.state.moves = [];
    roomCtx.state.winner = null;
    roomCtx.state.seqTracker = new SequenceTracker();
  },

  onPlayerJoin(roomCtx, player) {
    if (!roomCtx.state.turnOrder.includes(player.playerId)) {
      roomCtx.state.turnOrder.push(player.playerId);
    }
    if (roomCtx.state.turnOrder.length === 2 && roomCtx.roomStatus === 'LOBBY') {
      roomCtx.setRoomStatus('IN_GAME');
      roomCtx.broadcast('game:started', {
        currentTurn: roomCtx.state.turnOrder[roomCtx.state.turnIndex],
        players: roomCtx.state.turnOrder
      });
    }
  },

  onMessage(roomCtx, player, msg) {
    if (msg.type === GAME_MESSAGE_TYPES.END && player.role === 'host') {
      roomCtx.setRoomStatus('FINISHED');
      roomCtx.broadcast(GAME_MESSAGE_TYPES.ENDED, {
        endedBy: player.playerId,
        movesCount: roomCtx.state.moves.length
      });
      return;
    }

    if (msg.type !== GAME_MESSAGE_TYPES.MOVE && msg.type !== GAME_MESSAGE_TYPES.ACTION) {
      roomCtx.sendTo(player.playerId, GAME_MESSAGE_TYPES.REJECTED, {
        reason: 'UNSUPPORTED_ACTION',
        action: msg.type
      });
      return;
    }

    const seqCheck = roomCtx.state.seqTracker.validateAndAdvance(player.playerId, msg.seq);
    if (!seqCheck.ok) {
      roomCtx.sendError(player.playerId, ERROR_CODES.STALE_MESSAGE, `Duplicate or out-of-order move (${seqCheck.reason}).`, {
        seq: msg.seq,
        lastSeq: seqCheck.lastSeq
      });
      return;
    }

    if (roomCtx.state.turnOrder.length < 2) {
      roomCtx.sendTo(player.playerId, 'game:rejected', { reason: 'WAITING_FOR_PLAYERS' });
      return;
    }

    const expectedPlayerId = roomCtx.state.turnOrder[roomCtx.state.turnIndex];
    if (player.playerId !== expectedPlayerId) {
      roomCtx.sendTo(player.playerId, 'game:rejected', {
        reason: 'NOT_YOUR_TURN',
        expectedPlayerId
      });
      return;
    }

    const value = msg.payload && msg.payload.value;
    if (typeof value !== 'string' || value.trim().length === 0 || value.length > 32) {
      roomCtx.sendTo(player.playerId, 'game:rejected', { reason: 'INVALID_MOVE_VALUE' });
      return;
    }

    const move = {
      playerId: player.playerId,
      value: value.trim(),
      moveNumber: roomCtx.state.moves.length + 1
    };
    roomCtx.state.moves.push(move);
    roomCtx.state.turnIndex = (roomCtx.state.turnIndex + 1) % roomCtx.state.turnOrder.length;

    roomCtx.broadcast('game:move_applied', {
      move,
      nextTurn: roomCtx.state.turnOrder[roomCtx.state.turnIndex]
    });
  },

  onPlayerDisconnect(roomCtx, player, isTemporary) {
    if (isTemporary && roomCtx.roomStatus === 'IN_GAME') {
      roomCtx.setRoomStatus('PAUSED');
    }
  },

  onPlayerReconnect(roomCtx, player) {
    if (roomCtx.roomStatus === 'PAUSED') {
      roomCtx.setRoomStatus('IN_GAME');
    }
  },

  getSnapshot(roomCtx) {
    return {
      roomStatus: roomCtx.roomStatus,
      turnOrder: roomCtx.state.turnOrder,
      currentTurn: roomCtx.state.turnOrder[roomCtx.state.turnIndex] || null,
      moves: roomCtx.state.moves
    };
  }
};

module.exports = echoTurnSampleModule;
