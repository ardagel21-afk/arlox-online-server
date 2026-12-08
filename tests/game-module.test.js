'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const echoTurnSampleModule = require('../src/games/echo-turn-sample');
const { startTestServer, connectClient, closeClient } = require('./helpers');

const realtimeTickTestModule = {
  gameId: 'realtime-tick-sample',
  protoVersion: 2,
  mode: 'realtime-authoritative',
  minPlayers: 1,
  maxPlayers: 4,
  tickRateHz: 20,
  onRoomCreate(roomCtx) {
    roomCtx.state.counter = 0;
  },
  onTick(roomCtx) {
    roomCtx.state.counter += 1;
  },
  onMessage(roomCtx, player, msg) {
    if (msg.type === 'game:ping_state') {
      roomCtx.sendTo(player.playerId, 'game:state', {
        counter: roomCtx.state.counter,
        echo: msg.payload.tag || null
      });
    }
  }
};

const faultyModule = {
  gameId: 'faulty-game',
  protoVersion: 1,
  mode: 'turn-based',
  minPlayers: 1,
  maxPlayers: 2,
  onMessage(roomCtx, player, msg) {
    if (msg.type === 'game:crash') {
      throw new Error('Simulated module bug!');
    }
    roomCtx.sendTo(player.playerId, 'game:ok', {});
  }
};

test('1. GameModule kaydi, gecersiz modul reddi ve oyun/surum kontrolu', async () => {
  const { srv, url } = await startTestServer({
    games: [echoTurnSampleModule, realtimeTickTestModule]
  });
  const c = await connectClient(url);

  try {
    assert.throws(() => srv.registerGame({ gameId: 'INVALID!', protoVersion: 1, onMessage: () => {} }));
    assert.throws(() => srv.registerGame({ gameId: 'echo-turn-sample', protoVersion: 1, onMessage: () => {} }));

    // Bilinmeyen oyun
    c.sendPacket('room:create', { gameId: 'olmayan-oyun' });
    const err1 = await c.nextMessage();
    assert.equal(err1.payload.code, 'UNKNOWN_GAME');

    // Surum uyusmazligi
    c.sendPacket('room:create', { gameId: 'realtime-tick-sample', protoVersion: 99 });
    const err2 = await c.nextMessage();
    assert.equal(err2.payload.code, 'VERSION_MISMATCH');
  } finally {
    await closeClient(c);
    await srv.close();
  }
});

test('2. Farkli oyun modullerine eszamanli mesaj yonlendirme ve tick destegi', async () => {
  const { srv, url } = await startTestServer({
    games: [echoTurnSampleModule, realtimeTickTestModule]
  });
  const c1 = await connectClient(url);
  const c2 = await connectClient(url);
  const c3 = await connectClient(url);

  try {
    // Oda 1: echo-turn-sample
    c1.sendPacket('room:create', { gameId: 'echo-turn-sample', protoVersion: 1 });
    const r1 = await c1.nextMessage();
    c2.sendPacket('room:join', { roomCode: r1.payload.roomCode, gameId: 'echo-turn-sample' });
    await c2.nextMessage();
    await c1.nextMessage();
    await c1.nextMessage(); // game:started
    await c2.nextMessage(); // game:started

    // Oda 2: realtime-tick-sample
    c3.sendPacket('room:create', { gameId: 'realtime-tick-sample', protoVersion: 2 });
    const r2 = await c3.nextMessage();
    assert.equal(r2.payload.gameId, 'realtime-tick-sample');

    // Her iki oyuna eszamanli mesaj gonder
    await new Promise((r) => setTimeout(r, 120));
    c1.sendPacket('game:move', { value: 'X1' });
    c3.sendPacket('game:ping_state', { tag: 'check' });

    const moveApplied1 = await c1.nextMessage();
    const moveApplied2 = await c2.nextMessage();
    const tickState = await c3.nextMessage();

    assert.equal(moveApplied1.type, 'game:move_applied');
    assert.equal(moveApplied2.type, 'game:move_applied');
    assert.equal(tickState.type, 'game:state');
    assert.equal(tickState.payload.echo, 'check');
    assert.ok(tickState.payload.counter >= 1);
  } finally {
    await Promise.all([closeClient(c1), closeClient(c2), closeClient(c3)]);
    await srv.close();
  }
});

test('3. Bir oyun modulundeki hata sunucuyu cokertmez ve diger modulleri etkilemez', async () => {
  const { srv, url } = await startTestServer({
    games: [echoTurnSampleModule, faultyModule]
  });
  const faultyClient = await connectClient(url);
  const healthyClient = await connectClient(url);

  try {
    faultyClient.sendPacket('room:create', { gameId: 'faulty-game', protoVersion: 1 });
    await faultyClient.nextMessage();

    healthyClient.sendPacket('room:create', { gameId: 'echo-turn-sample', protoVersion: 1 });
    await healthyClient.nextMessage();

    // Hatali modulde exception tetikle
    faultyClient.sendPacket('game:crash', {});
    const err = await faultyClient.nextMessage();
    assert.equal(err.type, 'error');
    assert.equal(err.payload.code, 'GAME_MODULE_ERROR');

    // Hatali modul sonraki gecerli mesaji bile islemeye devam edebilmeli
    faultyClient.sendPacket('game:safe', {});
    const okMsg = await faultyClient.nextMessage();
    assert.equal(okMsg.type, 'game:ok');

    // Diger oyun modulu (echo-turn-sample) hic etkilenmeden calismali
    healthyClient.sendPacket('net:ping', { ts: 42 });
    const pong = await healthyClient.nextMessage();
    assert.equal(pong.type, 'net:pong');
    assert.equal(srv.roomManager.getRoomCount(), 2);
  } finally {
    await Promise.all([closeClient(faultyClient), closeClient(healthyClient)]);
    await srv.close();
  }
});
